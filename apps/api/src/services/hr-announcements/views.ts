/** What HR sees of the announcements: the list, one of them, and who has read and confirmed it. Counts are over the people it is for today. */
import type { HrAnnouncement } from "@prisma/client";
import {
  hrAnnouncementListQuerySchema,
  hrAnnouncementPeopleQuerySchema,
  hrAnnouncementStateOf,
  hrTagsOf,
  type HrAnnouncementList,
  type HrAnnouncementPeople,
  type HrAnnouncementPeopleFilter,
  type HrAnnouncementRow,
  type HrAnnouncementState,
  type HrAnnouncementView,
  type HrAudienceView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrAudienceOf, hrAudienceTest, hrAudienceViews, loadHrAudience, type HrAudienceDirectory } from "../hr-audience.js";
import { ownersWithTag, richTextEdits } from "../hr-media/text.js";
import { hrAnnouncementWordingOn } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { announcementNotFound, announcementState, assertAnnouncementWriter, type HrNewsActor } from "./core.js";
import { remindAnnouncementNow } from "./sending.js";

const LIST_SIZE = 25;
const PEOPLE_SIZE = 50;

type Receipt = { announcementId: string; userId: string; readAt: Date | null; confirmedAt: Date | null; confirmedRound: number | null };
const RECEIPT = { announcementId: true, userId: true, readAt: true, confirmedAt: true, confirmedRound: true } as const;
const confirmedNow = (a: HrAnnouncement, r: Receipt | undefined) => r !== undefined && r.confirmedRound === a.confirmRound;

function countsOf(a: HrAnnouncement, state: HrAnnouncementState, directory: HrAudienceDirectory, receipts: readonly Receipt[]): HrAnnouncementRow["counts"] {
  if (state === "DRAFT" || state === "SCHEDULED") return null;
  const people = new Set(directory.people.filter(hrAudienceTest(hrAudienceOf(a), directory)).map((p) => p.id));
  const own = receipts.filter((r) => r.announcementId === a.id && people.has(r.userId));
  return { people: people.size, read: own.filter((r) => r.readAt !== null).length, confirmed: own.filter((r) => confirmedNow(a, r)).length };
}

async function rowsOf(list: readonly HrAnnouncement[]): Promise<HrAnnouncementRow[]> {
  const now = new Date();
  const [directory, audiences, receipts] = await Promise.all([
    loadHrAudience(prisma),
    hrAudienceViews(prisma, list.map(hrAudienceOf)),
    prisma.hrAnnouncementReceipt.findMany({ where: { announcementId: { in: list.map((a) => a.id) }, readAt: { not: null } }, select: RECEIPT })
  ]);
  return list.map((a, i) => {
    const state = hrAnnouncementStateOf(a, now);
    return {
      id: a.id,
      version: a.version,
      title: a.title,
      state,
      audience: audiences[i] as HrAudienceView,
      needsConfirm: a.needsConfirm,
      publishAt: a.publishAt?.toISOString() ?? null,
      expiresAt: a.expiresAt?.toISOString() ?? null,
      counts: countsOf(a, state, directory, receipts),
      tags: hrTagsOf(a.body)
    };
  });
}

export async function listHrAnnouncements(actor: HrNewsActor, query: unknown): Promise<HrAnnouncementList> {
  assertAnnouncementWriter(actor);
  const { page: wanted, tag } = hrAnnouncementListQuerySchema.parse(query);
  const page = Number(wanted ?? 1);
  const where = tag ? { id: { in: await ownersWithTag("ANNOUNCEMENT", tag) } } : {};
  const [list, total, aiHelp] = await Promise.all([
    prisma.hrAnnouncement.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * LIST_SIZE, take: LIST_SIZE }),
    prisma.hrAnnouncement.count({ where }),
    hrAnnouncementWordingOn()
  ]);
  return { items: await rowsOf(list), total, page, pageSize: LIST_SIZE, aiHelp, can: { write: true } };
}

export async function getHrAnnouncement(actor: HrNewsActor, id: string): Promise<HrAnnouncementView> {
  assertAnnouncementWriter(actor);
  const a = await prisma.hrAnnouncement.findUnique({ where: { id } });
  if (!a) throw announcementNotFound();
  const [[row], people, directory] = await Promise.all([rowsOf([a]), loadHrOrgPeople(prisma, [a.publishedById ?? a.createdById]), loadHrAudience(prisma)]);
  const audience = new Set(directory.people.filter(hrAudienceTest(hrAudienceOf(a), directory)).map((p) => p.id));
  const rich = await richTextEdits("ANNOUNCEMENT", [{ id, text: a.body }], (userId) => audience.has(userId));
  const { state } = row as HrAnnouncementRow;
  const running = state === "SCHEDULED" || state === "LIVE";
  return {
    ...(row as HrAnnouncementRow),
    ...rich.get(id)!,
    body: a.body,
    sendEmail: a.sendEmail,
    author: hrOrgPersonOf(people, a.publishedById ?? a.createdById)?.name ?? "",
    can: { edit: running || state === "DRAFT", publish: state === "DRAFT", withdraw: a.status === "PUBLISHED", remove: state === "DRAFT", remind: state === "LIVE" && a.needsConfirm }
  };
}

const SHOWS: Record<HrAnnouncementPeopleFilter, (a: HrAnnouncement, r: Receipt | undefined) => boolean> = {
  ALL: () => true,
  NOT_READ: (_a, r) => !r?.readAt,
  NOT_CONFIRMED: (a, r) => !confirmedNow(a, r)
};

export async function getHrAnnouncementPeople(actor: HrNewsActor, id: string, query: unknown): Promise<HrAnnouncementPeople> {
  assertAnnouncementWriter(actor);
  const { show = "ALL", page: wanted = "1" } = hrAnnouncementPeopleQuerySchema.parse(query);
  const a = await prisma.hrAnnouncement.findUnique({ where: { id } });
  if (!a) throw announcementNotFound();
  const [directory, receipts] = await Promise.all([loadHrAudience(prisma), prisma.hrAnnouncementReceipt.findMany({ where: { announcementId: id }, select: RECEIPT })]);
  const of = new Map(receipts.map((r) => [r.userId, r]));
  const people = directory.people.filter(hrAudienceTest(hrAudienceOf(a), directory)).filter((p) => SHOWS[show](a, of.get(p.id)));
  const page = Number(wanted);
  return {
    total: people.length,
    page,
    pageSize: PEOPLE_SIZE,
    items: people.slice((page - 1) * PEOPLE_SIZE, page * PEOPLE_SIZE).map((p) => {
      const r = of.get(p.id);
      const confirmed = confirmedNow(a, r) ? (r?.confirmedAt ?? null) : null;
      return { id: p.id, name: p.name, avatarUrl: p.avatarUrl, department: p.department, readAt: r?.readAt?.toISOString() ?? null, confirmedAt: confirmed?.toISOString() ?? null };
    })
  };
}

/** Now, to everybody who has not confirmed and heard nothing for a day. */
export async function remindHrAnnouncement(actor: HrNewsActor, id: string): Promise<{ reminded: number }> {
  assertAnnouncementWriter(actor);
  const a = await prisma.hrAnnouncement.findUnique({ where: { id } });
  if (!a) throw announcementNotFound();
  if (!a.needsConfirm || hrAnnouncementStateOf(a, new Date()) !== "LIVE") throw announcementState("There is nobody to remind about this announcement.");
  return { reminded: await remindAnnouncementNow(a) };
}
