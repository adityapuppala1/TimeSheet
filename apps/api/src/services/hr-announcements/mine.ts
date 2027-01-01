/** What a reader sees: the announcements that are live and meant for them now. An account that is not an employee's has none. */
import { hrAnnouncementConfirmSchema, hrTagKey, hrTagQuerySchema, hrTagsOf, type HrMyAnnouncement, type HrMyAnnouncements } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrAudienceOf, hrAudienceTest, loadHrAudiencePerson } from "../hr-audience.js";
import { richTexts } from "../hr-media/text.js";
import { announcementNotFound, liveAnnouncements } from "./core.js";

async function liveFor(userId: string, ids?: readonly string[]) {
  const [{ person, directory }, live] = await Promise.all([
    loadHrAudiencePerson(prisma, userId),
    prisma.hrAnnouncement.findMany({ where: { AND: [liveAnnouncements(new Date()), ids ? { id: { in: [...ids] } } : {}] }, orderBy: [{ publishAt: "desc" }, { id: "desc" }] })
  ]);
  return person === null ? [] : live.filter((a) => hrAudienceTest(hrAudienceOf(a), directory)(person));
}

/** Whether one of these is there for them now: who may open its pictures and videos. Nothing is written. */
export const maySeeAnnouncement = async (userId: string, ids: readonly string[]): Promise<boolean> => (await liveFor(userId, ids)).length > 0;

export async function getMyHrAnnouncements(userId: string, query: unknown = {}): Promise<HrMyAnnouncements> {
  const { tag } = hrTagQuerySchema.parse(query);
  const live = await liveFor(userId);
  const rich = await richTexts("ANNOUNCEMENT", live.map((a) => ({ id: a.id, text: a.body })), "MINE");
  const receipts = await prisma.hrAnnouncementReceipt.findMany({ where: { userId, announcementId: { in: live.map((a) => a.id) } } });
  const of = new Map(receipts.map((r) => [r.announcementId, r]));
  const items = live.map((a): HrMyAnnouncement => {
    const r = of.get(a.id);
    const confirmed = r?.confirmedRound === a.confirmRound;
    return {
      id: a.id,
      title: a.title,
      body: a.body,
      ...rich.get(a.id)!,
      publishedAt: a.publishAt!.toISOString(),
      expiresAt: a.expiresAt?.toISOString() ?? null,
      needsConfirm: a.needsConfirm,
      round: a.confirmRound,
      read: Boolean(r?.readAt),
      confirmedAt: confirmed ? (r?.confirmedAt?.toISOString() ?? null) : null,
      changedSince: a.needsConfirm && !confirmed && Boolean(r?.confirmedRound)
    };
  });
  const shown = tag ? live.filter((a) => hrTagsOf(a.body).includes(hrTagKey(tag))).map((a) => a.id) : null;
  return { items: shown ? items.filter((i) => shown.includes(i.id)) : items, unread: items.filter((i) => !i.read).length, toConfirm: items.filter((i) => i.needsConfirm && i.confirmedAt === null).length };
}

/** 404 for one that is not meant for them, so nobody learns that it exists. */
async function oneOf(userId: string, id: string) {
  const found = (await liveFor(userId)).find((a) => a.id === id);
  if (!found) throw announcementNotFound();
  await prisma.hrAnnouncementReceipt.createMany({ data: [{ announcementId: id, userId }], skipDuplicates: true });
  return found;
}

export async function readHrAnnouncement(userId: string, id: string): Promise<HrMyAnnouncements> {
  await oneOf(userId, id);
  await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: id, userId, readAt: null }, data: { readAt: new Date() } });
  return getMyHrAnnouncements(userId);
}

export async function confirmHrAnnouncement(userId: string, id: string, body: unknown): Promise<HrMyAnnouncements> {
  const { round } = hrAnnouncementConfirmSchema.parse(body);
  const a = await oneOf(userId, id);
  if (!a.needsConfirm) throw new AppError(409, "This announcement needs no confirmation.", { code: "HR_ANNOUNCEMENT_STATE" });
  if (a.confirmRound !== round) throw new AppError(409, "HR changed this announcement. Read it again, then confirm it.", { code: "HR_ANNOUNCEMENT_CHANGED" });
  const now = new Date();
  await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: id, userId, readAt: null }, data: { readAt: now } });
  await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: id, userId, OR: [{ confirmedRound: null }, { confirmedRound: { lt: round } }] }, data: { confirmedAt: now, confirmedRound: round } });
  return getMyHrAnnouncements(userId);
}
