/** Hashtags and mentions of a text: kept in step with it, names looked up at every read, and what goes with a person who is erased. */
import type { Prisma } from "@prisma/client";
import {
  HR_FORMER_USER,
  HR_MENTION_FORMER,
  HR_MENTIONS_MAX,
  hrMentionSearchSchema,
  hrMentionsOf,
  hrMentionToken,
  hrTagKey,
  hrTagsOf,
  type HrMentionChoices,
  type HrMentionedPerson,
  type HrRichText,
  type HrRichTextEdit
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";
import type { HrMediaOwner, HrMediaOwnerKind, HrMediaSide, Tx } from "./core.js";
import { mediaViews } from "./items.js";

const ownerWhere = ({ kind, id }: HrMediaOwner) => ({ ownerKind: kind, ownerId: id });

/* ---------- Writing ---------- */

/** Who is named now and was not before must work here. Somebody who left since then may stay in the text. */
async function assertMentions(tx: Tx, text: string, before: string): Promise<string[]> {
  const ids = hrMentionsOf(text);
  if (ids.length > HR_MENTIONS_MAX) throw new AppError(422, `Mention ${HR_MENTIONS_MAX} people or fewer.`, { code: "HR_MENTION_TOO_MANY" });
  const known = new Set(hrMentionsOf(before));
  const fresh = ids.filter((id) => !known.has(id));
  const working = new Set((await tx.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { id: { in: fresh } }] }, select: { id: true } })).map((u) => u.id));
  if (!fresh.every((id) => working.has(id))) throw new AppError(422, "Somebody you mention does not work here any more. Choose them again from the list.", { code: "HR_MENTION_UNKNOWN" });
  return ids;
}
/** In the transaction that writes the text. `before`: the text it replaces. Who was told once stays marked, so nobody hears of it twice. */
export async function saveTextTx(tx: Tx, owner: HrMediaOwner, text: string, before = ""): Promise<void> {
  const ids = await assertMentions(tx, text, before);
  const where = ownerWhere(owner);
  const tags = hrTagsOf(text);
  await tx.hrTextTag.deleteMany({ where: { ...where, tag: { notIn: tags } } });
  await tx.hrTextTag.createMany({ data: tags.map((tag) => ({ ...where, tag })), skipDuplicates: true });
  await tx.hrTextMention.updateMany({ where: { ...where, userId: { notIn: ids } }, data: { current: false } });
  await tx.hrTextMention.createMany({ data: ids.map((userId) => ({ ...where, userId })), skipDuplicates: true });
  await tx.hrTextMention.updateMany({ where: { ...where, userId: { in: ids } }, data: { current: true } });
}

/* ---------- Reading ---------- */

export const ownersWithTag = async (kind: HrMediaOwnerKind, tag: string): Promise<string[]> => (await prisma.hrTextTag.findMany({ where: { ownerKind: kind, tag: hrTagKey(tag) }, select: { ownerId: true } })).map((t) => t.ownerId);

async function loadNamed(ids: readonly string[]): Promise<Map<string, HrMentionedPerson>> {
  const rows = ids.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true, avatarUrl: true, status: true, deletedAt: true } });
  const here = rows.filter((r) => r.status !== "INACTIVE" && r.deletedAt === null);
  return new Map(here.map((r) => [r.id, { id: r.id, name: r.name, avatarUrl: r.avatarUrl, left: false }]));
}
const former = (id: string): HrMentionedPerson => ({ id, name: HR_FORMER_USER, avatarUrl: null, left: true });

export interface OwnedText {
  id: string;
  text: string;
}
export const NO_RICH_TEXT: HrRichText = { media: [], tags: [], people: [] };
/** Beside each text: what a page needs to show it. */
export async function richTexts(kind: HrMediaOwnerKind, texts: readonly OwnedText[], side: HrMediaSide): Promise<Map<string, HrRichText>> {
  const mentions = new Map(texts.map((t) => [t.id, hrMentionsOf(t.text)]));
  const [media, named] = await Promise.all([mediaViews(kind, texts.map((t) => t.id), side), loadNamed([...new Set([...mentions.values()].flat())])]);
  return new Map(texts.map((t) => [t.id, { media: media.get(t.id) ?? [], tags: hrTagsOf(t.text), people: (mentions.get(t.id) ?? []).map((id) => named.get(id) ?? former(id)) }]));
}
/** For HR, who also sees which of them can't see it. */
export async function richTextEdits(kind: HrMediaOwnerKind, texts: readonly OwnedText[], reaches: (userId: string) => boolean): Promise<Map<string, HrRichTextEdit>> {
  const all = await richTexts(kind, texts, "HR");
  return new Map([...all].map(([id, rich]) => [id, { ...rich, people: rich.people.map((p) => ({ ...p, inAudience: reaches(p.id) })) }]));
}

const CHOICES = 20;
/** For the "@" of an editor: name, job title and picture, nothing else. The caller has checked who asks. */
export async function searchMentionPeople(query: unknown): Promise<HrMentionChoices> {
  const words = (hrMentionSearchSchema.parse(query).q ?? "").split(/\s+/).filter(Boolean);
  const rows = await prisma.user.findMany({
    where: { AND: [ACTIVE_EMPLOYEE_WHERE, ...words.map((w) => ({ name: { contains: w } }))] },
    select: { id: true, name: true, designation: true, avatarUrl: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: CHOICES
  });
  return { items: rows.map(({ designation, ...r }) => ({ ...r, jobTitle: designation?.trim() || null })) };
}

/* ---------- For AI ---------- */

/** People become "[person 1]" before a text goes to a model. `back` puts them in again; one the model made up is left out. */
export function withoutPeople(text: string): { text: string; back: (answer: string) => string } {
  const ids = [...hrMentionsOf(text), ...(text.includes(hrMentionToken(HR_MENTION_FORMER)) ? [HR_MENTION_FORMER] : [])];
  const label = (i: number) => `[person ${i + 1}]`;
  return {
    text: ids.reduce((t, id, i) => t.replaceAll(hrMentionToken(id), label(i)), text),
    back: (answer) => answer.replaceAll(/\[person (\d{1,3})\]/gi, (_all, n: string) => (ids[Number(n) - 1] === undefined ? "" : hrMentionToken(ids[Number(n) - 1]!)))
  };
}

/* ---------- A person's own ---------- */

/** What they are mentioned in now. */
export const mentionedIn = async (db: Prisma.TransactionClient, kind: HrMediaOwnerKind, userId: string): Promise<string[]> => (await db.hrTextMention.findMany({ where: { ownerKind: kind, userId, current: true }, select: { ownerId: true }, orderBy: { ownerId: "asc" } })).map((m) => m.ownerId);
/** The same with what named them before. */
export const everMentionedIn = async (db: Prisma.TransactionClient, kind: HrMediaOwnerKind, userId: string): Promise<string[]> => (await db.hrTextMention.findMany({ where: { ownerKind: kind, userId }, select: { ownerId: true }, orderBy: { ownerId: "asc" } })).map((m) => m.ownerId);

interface TextStore {
  lock: (tx: Tx, id: string) => Promise<unknown>;
  read: (tx: Tx, id: string) => Promise<string | null>;
  /** In one statement, so what HR saves at the same moment is not lost. */
  replace: (tx: Tx, id: string, from: string, to: string) => Promise<unknown>;
  withHashSign: () => Promise<{ id: string }[]>;
}
const STORES: Record<HrMediaOwnerKind, TextStore> = {
  ANNOUNCEMENT: {
    read: async (tx, id) => (await tx.hrAnnouncement.findUnique({ where: { id }, select: { body: true } }))?.body ?? null,
    lock: (tx, id) => tx.$queryRaw`SELECT id FROM \`HrAnnouncement\` WHERE id = ${id} FOR UPDATE`,
    replace: (tx, id, from, to) => tx.$executeRaw`UPDATE \`HrAnnouncement\` SET body = REPLACE(body, ${from}, ${to}) WHERE id = ${id}`,
    withHashSign: () => prisma.hrAnnouncement.findMany({ where: { body: { contains: "#" } }, select: { id: true } })
  },
  SURVEY: {
    read: async (tx, id) => (await tx.hrSurvey.findUnique({ where: { id }, select: { intro: true } }))?.intro ?? null,
    lock: (tx, id) => tx.$queryRaw`SELECT id FROM \`HrSurvey\` WHERE id = ${id} FOR UPDATE`,
    replace: (tx, id, from, to) => tx.$executeRaw`UPDATE \`HrSurvey\` SET intro = REPLACE(intro, ${from}, ${to}) WHERE id = ${id}`,
    withHashSign: () => prisma.hrSurvey.findMany({ where: { intro: { contains: "#" } }, select: { id: true } })
  },
  LESSON: {
    read: async (tx, id) => (await tx.hrLearningLesson.findUnique({ where: { id }, select: { body: true } }))?.body ?? null,
    lock: (tx, id) => tx.$queryRaw`SELECT id FROM \`HrLearningLesson\` WHERE id = ${id} FOR UPDATE`,
    replace: (tx, id, from, to) => tx.$executeRaw`UPDATE \`HrLearningLesson\` SET body = REPLACE(body, ${from}, ${to}) WHERE id = ${id}`,
    withHashSign: () => prisma.hrLearningLesson.findMany({ where: { kind: "TEXT", body: { contains: "#" } }, select: { id: true } })
  }
};
/** The text stays, without the person: their id in it becomes "former". */
export async function eraseMentionTx(tx: Tx, owner: HrMediaOwner, userId: string): Promise<void> {
  await STORES[owner.kind].replace(tx, owner.id, hrMentionToken(userId), hrMentionToken(HR_MENTION_FORMER));
  await tx.hrTextMention.deleteMany({ where: { ...ownerWhere(owner), userId } });
}

/* ---------- Texts from before there were hashtags ---------- */

const filled = new Set<string>();
/** Finds the hashtags of texts that have none stored, so the filter knows them too. Once for a workspace after each start of the server: what is there already stays as it is. */
export async function fillTextTags(): Promise<number> {
  const { orgId } = requireTenantContext();
  if (filled.has(orgId)) return 0;
  let added = 0;
  for (const [kind, store] of Object.entries(STORES) as [HrMediaOwnerKind, TextStore][]) {
    const known = new Set((await prisma.hrTextTag.findMany({ where: { ownerKind: kind }, select: { ownerId: true }, distinct: ["ownerId"] })).map((t) => t.ownerId));
    for (const { id } of (await store.withHashSign()).filter((t) => !known.has(t.id))) {
      added += await prisma.$transaction(async (tx) => {
        await store.lock(tx, id);
        const tags = hrTagsOf((await store.read(tx, id)) ?? "");
        return (await tx.hrTextTag.createMany({ data: tags.map((tag) => ({ ownerKind: kind, ownerId: id, tag })), skipDuplicates: true })).count;
      });
    }
  }
  filled.add(orgId);
  return added;
}
export const forgetFilledForTests = (): void => filled.clear();
