/**
 * V28 Celebrations page (/app/celebrations): today's hero, this week, the next 30 days, one stored
 * note per occasion, and the wishes wall. Built on celebrations.service.ts and held to its rules:
 *
 *   - Same people: everyone counted in the workspace (visibleWhere), opted-out people left out.
 *   - Same privacy: day and month only, never a birth year or an age. The model is given a first
 *     name, the occasion and the years of service (anniversaries) — see celebration-messages.ts.
 *
 * THE NOTE. Written once per person per occasion (userId + kind + the day it falls on) and stored,
 * so everyone sees the same words. Lazily, on a page load: the first request inserts the row with a
 * 5-minute lease (`lockedUntil`) and writes it; a concurrent request finds the row and shows
 * "pending" instead of writing a second one; an expired lease (a crashed writer) is taken over with
 * a compare-and-set. With AI on, the model call runs after the response (the page polls); with AI
 * off, over budget or failing, a hand-written template is stored straight away.
 *
 * THE WISHES WALL. Anyone who can see the person may post one wish (1 to 280 characters, plain text)
 * per occasion, during the week of the occasion, but not to themselves. Everyone who can see the
 * person sees the wall. The author may delete their own; ADMIN and SUPER_ADMIN may delete any, and
 * every post and delete is audit-logged (without the text). The person gets ONE in-app notification
 * per occasion, updated with the count, and at most one push an hour — never an email.
 */
import { z } from "zod";
import type { CelebrationKind } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { dayKeySchema } from "../utils/day-key.js";
import { audit } from "./audit.service.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { generateCelebrationMessage, getGlobalAISettings } from "./ai.service.js";
import { celebrationsInRange, isCelebrationsOn, listCelebrations, listCelebrationsMonth, sectionFor, visibleWhere, weekOf, type CelebrationItem, type CelebrationSection } from "./celebrations.service.js";
import { occasionFor, parseCelebrationCopy, safeFirstName, templateCopy, toneFor } from "./celebration-messages.js";
import { pushWishes } from "./company-news/wishes.js";
import { dispatchNotification } from "./notify.service.js";

type Actor = { id: string; role: string };

/** Longer than one model call's timeout times the providers callChat may fall through, so a slow
 *  but healthy writer is never taken over mid-call. writeNote is first-writer-wins regardless. */
export const LEASE_MS = 5 * 60_000;
/** Notes started per request. The rest stay pending and the page's poll starts the next batch. */
const MAX_WRITES_PER_REQUEST = 6;
const MODERATOR_ROLES = new Set(["ADMIN", "SUPER_ADMIN"]);
export const WISH_MAX_CHARS = 280;

const dayDate = (key: string) => new Date(`${key}T00:00:00Z`);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const occasionKey = (userId: string, kind: string, date: string) => `${userId}|${kind}|${date}`;
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

export interface CelebrationNote {
  short: string;
  special: string;
  source: "AI" | "TEMPLATE";
}

export interface CelebrationPageItem extends CelebrationItem {
  section: CelebrationSection;
  isMe: boolean;
  /** Today and this week only; null while it is being written (see messagePending) or for later weeks. */
  message: CelebrationNote | null;
  messagePending: boolean;
  wishCount: number;
  /** The viewer may post a wish now: not themselves, the occasion is this week, none posted yet. */
  canWish: boolean;
  hasWished: boolean;
}

/* ------------------------------------------------------------------ *
 * The note
 * ------------------------------------------------------------------ */

/** Writes in flight after a response, so a test (or a graceful shutdown) can wait for them. */
const inFlight = new Set<Promise<void>>();
export async function settleCelebrationWrites(): Promise<void> {
  await Promise.allSettled([...inFlight]);
}

/** Writes one note into a row this request holds the lease on. Never throws. */
export async function writeNote(rowId: string, item: CelebrationItem, actorId: string, useAi: boolean, random: () => number = Math.random): Promise<void> {
  const firstName = safeFirstName(item.name);
  let copy = null as ReturnType<typeof parseCelebrationCopy>;
  let source: "AI" | "TEMPLATE" = "TEMPLATE";
  let model: string | null = null;
  if (useAi) {
    try {
      // First name, occasion, tone. Nothing else about the person reaches the model.
      const r = await generateCelebrationMessage({ firstName, occasion: occasionFor(item.kind, item.years), tone: toneFor(item.kind, item.years), kind: item.kind, years: item.years, userId: actorId });
      copy = parseCelebrationCopy(r.text, item.kind, item.years);
      if (copy) {
        source = "AI";
        model = r.model.slice(0, 120);
      }
    } catch {
      // AI off for this call, over budget, or the provider failed: a template, never an error.
    }
  }
  copy ??= templateCopy(item.kind, firstName, item.years, random);
  try {
    // First writer wins: a writer whose lease expired and was taken over cannot overwrite the note
    // someone else has already stored, so everyone keeps seeing the same words.
    await prisma.celebrationMessage.updateMany({ where: { id: rowId, short: null }, data: { short: copy.short, special: copy.special, source, model, lockedUntil: null } });
  } catch (error) {
    console.error("[celebrations] could not store a note:", (error as Error).message);
  }
}

/** Takes the lease on one occasion's note: a new row, or an abandoned one. The row id when won. */
async function claim(item: CelebrationItem, existing: { id: string; short: string | null; lockedUntil: Date | null } | undefined, now: Date): Promise<string | null> {
  const lockedUntil = new Date(now.getTime() + LEASE_MS);
  if (!existing) {
    try {
      const row = await prisma.celebrationMessage.create({ data: { userId: item.userId, kind: item.kind, date: dayDate(item.date), lockedUntil }, select: { id: true } });
      return row.id;
    } catch (error) {
      if (isUniqueViolation(error)) return null; // somebody else is writing it
      throw error;
    }
  }
  if (existing.short !== null) return null;
  if (existing.lockedUntil && existing.lockedUntil > now) return null;
  const taken = await prisma.celebrationMessage.updateMany({
    where: { id: existing.id, short: null, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil }
  });
  return taken.count === 1 ? existing.id : null;
}

/** A finished row as a note; null while it is still being written. */
function storedNote(row: { short: string | null; special: string | null; source: string | null } | null | undefined): CelebrationNote | null {
  if (!row?.short) return null;
  return { short: row.short, special: row.special ?? row.short, source: row.source === "AI" ? "AI" : "TEMPLATE" };
}

/** The stored notes for `items`, starting the missing ones. */
async function notesFor(items: CelebrationItem[], actorId: string, now: Date): Promise<Map<string, { note: CelebrationNote | null; pending: boolean }>> {
  const out = new Map<string, { note: CelebrationNote | null; pending: boolean }>();
  if (items.length === 0) return out;
  const dates = items.map((i) => i.date).sort();
  const rows = await prisma.celebrationMessage.findMany({
    where: { userId: { in: [...new Set(items.map((i) => i.userId))] }, date: { gte: dayDate(dates[0]), lte: dayDate(dates[dates.length - 1]) } },
    select: { id: true, userId: true, kind: true, date: true, short: true, special: true, source: true, lockedUntil: true }
  });
  const byKey = new Map(rows.map((r) => [occasionKey(r.userId, r.kind, dayKey(r.date)), r]));
  let useAi: boolean | null = null;
  let started = 0;
  for (const item of items) {
    const key = occasionKey(item.userId, item.kind, item.date);
    const row = byKey.get(key);
    const stored = storedNote(row);
    if (stored) {
      out.set(key, { note: stored, pending: false });
      continue;
    }
    out.set(key, { note: null, pending: true });
    if (started >= MAX_WRITES_PER_REQUEST) continue;
    const rowId = await claim(item, row, now);
    if (!rowId) continue;
    started += 1;
    useAi ??= await getGlobalAISettings().then((s) => s.aiEnabled && s.celebrationMessagesEnabled).catch(() => false);
    if (!useAi) {
      // No network call: store the template now and show it in this very response.
      await writeNote(rowId, item, actorId, false);
      const written = storedNote(await prisma.celebrationMessage.findUnique({ where: { id: rowId }, select: { short: true, special: true, source: true } }));
      if (written) out.set(key, { note: written, pending: false });
      continue;
    }
    // AI: after the response. Tenant context follows the detached chain (AsyncLocalStorage).
    const job = writeNote(rowId, item, actorId, true).finally(() => inFlight.delete(job));
    inFlight.add(job);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * The page
 * ------------------------------------------------------------------ */

export async function getCelebrationsPage(actor: Actor, now = new Date()) {
  const list = await listCelebrations(actor, now, "upcoming");
  if (!list.enabled) return { enabled: false as const, items: [] as CelebrationPageItem[] };
  const { today, weekFrom, weekTo, from, to } = list;
  const near = list.items.filter((i) => i.date <= weekTo);
  const [notes, counts, mine] = await Promise.all([
    notesFor(near, actor.id, now),
    near.length
      ? prisma.celebrationWish.groupBy({
          by: ["celebrantId", "kind", "date"],
          where: { celebrantId: { in: [...new Set(near.map((i) => i.userId))] }, date: { gte: dayDate(weekFrom), lte: dayDate(weekTo) } },
          _count: { _all: true }
        })
      : Promise.resolve([]),
    near.length
      ? prisma.celebrationWish.findMany({ where: { authorId: actor.id, date: { gte: dayDate(weekFrom), lte: dayDate(weekTo) } }, select: { celebrantId: true, kind: true, date: true } })
      : Promise.resolve([])
  ]);
  const countBy = new Map(counts.map((c) => [occasionKey(c.celebrantId, c.kind, dayKey(c.date)), c._count._all]));
  const wished = new Set(mine.map((w) => occasionKey(w.celebrantId, w.kind, dayKey(w.date))));
  const items: CelebrationPageItem[] = list.items.map((item) => {
    const key = occasionKey(item.userId, item.kind, item.date);
    const section = sectionFor(item.date, today, weekTo);
    const isMe = item.userId === actor.id;
    const n = notes.get(key);
    const hasWished = wished.has(key);
    return {
      ...item,
      section,
      isMe,
      message: n?.note ?? null,
      messagePending: n?.pending ?? false,
      wishCount: countBy.get(key) ?? 0,
      canWish: section !== "COMING_UP" && !isMe && !hasWished,
      hasWished
    };
  });
  return { enabled: true as const, today, weekFrom, weekTo, from, to, items };
}

/**
 * The calendar's month: the same items as the page (section, isMe, wish count, canWish), from the
 * same visibility function and field list. Notes are only READ (this week's, if already stored);
 * browsing a calendar never starts a note or calls the model.
 */
export async function getCelebrationsMonthPage(actor: Actor, month: string, now = new Date()) {
  const list = await listCelebrationsMonth(actor, month, now);
  if (!list.enabled) return { enabled: false as const, items: [] as CelebrationPageItem[] };
  const { today, weekFrom, weekTo, from, to } = list;
  const near = list.items.filter((i) => i.date >= weekFrom && i.date <= weekTo);
  const [rows, counts, mine] = near.length
    ? await Promise.all([
        prisma.celebrationMessage.findMany({
          where: { userId: { in: [...new Set(near.map((i) => i.userId))] }, date: { gte: dayDate(weekFrom), lte: dayDate(weekTo) } },
          select: { userId: true, kind: true, date: true, short: true, special: true, source: true }
        }),
        prisma.celebrationWish.groupBy({
          by: ["celebrantId", "kind", "date"],
          where: { celebrantId: { in: [...new Set(near.map((i) => i.userId))] }, date: { gte: dayDate(weekFrom), lte: dayDate(weekTo) } },
          _count: { _all: true }
        }),
        prisma.celebrationWish.findMany({ where: { authorId: actor.id, date: { gte: dayDate(weekFrom), lte: dayDate(weekTo) } }, select: { celebrantId: true, kind: true, date: true } })
      ])
    : [[], [], []];
  const noteBy = new Map(rows.map((r) => [occasionKey(r.userId, r.kind, dayKey(r.date)), storedNote(r)]));
  const countBy = new Map(counts.map((c) => [occasionKey(c.celebrantId, c.kind, dayKey(c.date)), c._count._all]));
  const wished = new Set(mine.map((w) => occasionKey(w.celebrantId, w.kind, dayKey(w.date))));
  const items: CelebrationPageItem[] = list.items.map((item) => {
    const key = occasionKey(item.userId, item.kind, item.date);
    const section = sectionFor(item.date, today, weekTo);
    const isMe = item.userId === actor.id;
    const hasWished = wished.has(key);
    return {
      ...item,
      section,
      isMe,
      message: noteBy.get(key) ?? null,
      messagePending: false,
      wishCount: countBy.get(key) ?? 0,
      // Earlier weeks (browsing the calendar back) read as THIS_WEEK by sectionFor, but are closed.
      canWish: item.date >= weekFrom && section !== "COMING_UP" && !isMe && !hasWished,
      hasWished
    };
  });
  return { enabled: true as const, today, weekFrom, weekTo, from, to, items };
}

/* ------------------------------------------------------------------ *
 * The wishes wall
 * ------------------------------------------------------------------ */

const isoDay = dayKeySchema("Use YYYY-MM-DD");
const kindSchema = z.enum(["BIRTHDAY", "ANNIVERSARY"]);

export const occasionQuery = z.object({ userId: z.string().min(1).max(64), kind: kindSchema, date: isoDay }).strict();
export const wishBody = z.object({ userId: z.string().min(1).max(64), kind: kindSchema, date: isoDay, body: z.string().max(2000) }).strict();

/** Control (Cc), format (Cf: zero-width marks, bidi overrides that can disguise text) and line or
 *  paragraph separator (Zl, Zp) characters. */
const HIDDEN_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Plain text: every HIDDEN_CHAR dropped except the newline (at most two in a row kept), trimmed. */
export function cleanWish(text: string): string {
  const kept = [...text.replace(/\r\n?/g, "\n")].filter((ch) => ch === "\n" || !HIDDEN_CHAR.test(ch)).join("");
  return kept.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The occasion, if `actor` may see the person and it is a real one: the person is counted in the
 * workspace (active, not deleted, not an agent), has not opted out, and their birthday or
 * anniversary falls on `date`. Anything else is the same 404, so the answer says nothing about
 * opted-out, deactivated or unknown people.
 */
async function resolveOccasion(actor: Actor, celebrantId: string, kind: CelebrationKind, date: string) {
  if (!(await isCelebrationsOn())) throw new AppError(404, "Celebrations are switched off.");
  const person = await prisma.user.findFirst({
    where: { AND: [visibleWhere(actor), { id: celebrantId }, { celebrationsOptOut: false }] },
    select: { id: true, name: true, avatarUrl: true, designation: true, dateOfBirth: true, joinDate: true, celebrationsOptOut: true }
  });
  const item = person ? celebrationsInRange([person], date, date).find((i) => i.kind === kind) : undefined;
  if (!item) throw new AppError(404, "No such celebration.");
  return item;
}

/** Wishes are open during the week the occasion falls in (what the page shows as today and this week). */
function openForWishes(date: string, now: Date): boolean {
  const week = weekOf(todayKeyFor(now, null, serverTimezone));
  return date >= week.from && date <= week.to;
}

export async function listWishes(actor: Actor, q: z.infer<typeof occasionQuery>, now = new Date()) {
  const item = await resolveOccasion(actor, q.userId, q.kind, q.date);
  const rows = await prisma.celebrationWish.findMany({
    where: { celebrantId: item.userId, kind: item.kind, date: dayDate(item.date) },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: { id: true, body: true, createdAt: true, authorId: true, author: { select: { id: true, name: true, avatarUrl: true } } }
  });
  const moderator = MODERATOR_ROLES.has(actor.role);
  const mine = rows.find((r) => r.authorId === actor.id);
  return {
    occasion: { userId: item.userId, name: item.name, kind: item.kind, date: item.date, years: item.years },
    canWish: item.userId !== actor.id && !mine && openForWishes(item.date, now),
    wishes: rows.map((r) => ({
      id: r.id,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      author: { id: r.author.id, name: r.author.name, avatarUrl: r.author.avatarUrl ?? null },
      mine: r.authorId === actor.id,
      canDelete: r.authorId === actor.id || item.userId === actor.id || moderator
    }))
  };
}

export async function postWish(actor: Actor, input: z.infer<typeof wishBody>, now = new Date()) {
  const item = await resolveOccasion(actor, input.userId, input.kind, input.date);
  if (item.userId === actor.id) throw new AppError(403, "You cannot send wishes to yourself.");
  if (!openForWishes(item.date, now)) throw new AppError(422, "Wishes are open during the week of the celebration.");
  const body = cleanWish(input.body);
  const chars = [...body].length; // characters, as MySQL counts them, not UTF-16 units
  if (chars < 1 || chars > WISH_MAX_CHARS) throw new AppError(422, `A wish is 1 to ${WISH_MAX_CHARS} characters.`);
  let created: { id: string };
  try {
    created = await prisma.celebrationWish.create({
      data: { celebrantId: item.userId, kind: item.kind, date: dayDate(item.date), authorId: actor.id, body },
      select: { id: true }
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError(409, "You have already sent a wish for this celebration.");
    throw error;
  }
  // The text stays out of the audit row: it is read far more widely than the wall.
  await audit(actor.id, "celebration.wish_posted", "CelebrationWish", created.id, { celebrantId: item.userId, kind: item.kind, date: item.date, length: chars });
  await notifyCelebrant(item.userId, item.kind, item.date).catch((error) => console.error("[celebrations] wish notification failed:", (error as Error).message));
  return { id: created.id };
}

/**
 * Author: their own. The celebrant: any wish on their own wall. ADMIN / SUPER_ADMIN: any
 * (moderation). Works while the feature is switched off, so an admin can still clean up after
 * turning it off. Anyone else: 403 if they can see the person, 404 otherwise.
 */
export async function deleteWish(actor: Actor, wishId: string) {
  const wish = await prisma.celebrationWish.findUnique({ where: { id: wishId }, select: { id: true, authorId: true, celebrantId: true, kind: true, date: true } });
  if (!wish) throw new AppError(404, "Wish not found.");
  const isAuthor = wish.authorId === actor.id;
  const isCelebrant = wish.celebrantId === actor.id;
  const moderator = MODERATOR_ROLES.has(actor.role);
  if (!isAuthor && !isCelebrant && !moderator) {
    const visible = await prisma.user.findFirst({ where: { AND: [visibleWhere(actor), { id: wish.celebrantId }] }, select: { id: true } });
    throw visible ? new AppError(403, "Only the author, the person celebrating or an admin can delete a wish.") : new AppError(404, "Wish not found.");
  }
  await prisma.celebrationWish.delete({ where: { id: wish.id } });
  await audit(actor.id, deleteAction(isAuthor, isCelebrant), "CelebrationWish", wish.id, {
    celebrantId: wish.celebrantId,
    authorId: wish.authorId,
    kind: wish.kind,
    date: dayKey(wish.date),
    moderated: !isAuthor && !isCelebrant
  });
  const date = dayKey(wish.date);
  await notifyCelebrant(wish.celebrantId, wish.kind, date, true).catch(() => undefined);
  return { ok: true };
}

/** Pure: which audit action a delete is. The author's own delete wins over the other two. */
export function deleteAction(isAuthor: boolean, isCelebrant: boolean): string {
  if (isAuthor) return "celebration.wish_deleted";
  return isCelebrant ? "celebration.wish_removed_by_celebrant" : "celebration.wish_moderated";
}

/** Pure: the notification's words for `count` wishes. */
export function wishDigestText(kind: CelebrationKind, count: number): { title: string; body: string } {
  const title = kind === "BIRTHDAY" ? "Birthday wishes from your colleagues" : "Work anniversary wishes from your colleagues";
  const who = count === 1 ? "1 colleague has" : `${count} colleagues have`;
  return { title, body: `${who} sent you wishes. Open Celebrations to read them.` };
}

/**
 * ONE in-app row per occasion, keyed by its link: created on the first wish, its count updated after
 * that (and after a delete). In-app only — `celebration.wishes` has no email leg in SETTINGS_FIELD.
 *
 * Two first wishes at the same moment can both find no row and both create one, so after a create
 * the duplicates are removed: every writer keeps the OLDEST row (createdAt, then id), so concurrent
 * writers agree on which one survives. A new wish marks the row unread and unhandled again, so the
 * person sees that more arrived; a delete only corrects the count.
 */
async function notifyCelebrant(celebrantId: string, kind: CelebrationKind, date: string, onlyUpdate = false) {
  const link = `/app/celebrations?occasion=${kind.toLowerCase()}-${date}`;
  const where = { userId: celebrantId, category: "celebration.wishes", link };
  const oldestFirst = [{ createdAt: "asc" as const }, { id: "asc" as const }];
  const count = await prisma.celebrationWish.count({ where: { celebrantId, kind, date: dayDate(date) } });
  const text = wishDigestText(kind, count);
  const existing = await prisma.notification.findFirst({ where, orderBy: oldestFirst, select: { id: true } });
  if (existing) {
    if (count === 0) await prisma.notification.deleteMany({ where });
    else await prisma.notification.update({ where: { id: existing.id }, data: { body: text.body, ...(onlyUpdate ? {} : { readAt: null, handledAt: null }) } });
    if (!onlyUpdate && count > 0) await pushWishes(celebrantId, existing.id, link);
    return;
  }
  if (onlyUpdate || count === 0) return;
  await dispatchNotification({ userId: celebrantId, category: "celebration.wishes", title: text.title, body: text.body, link, noPush: true });
  const rows = await prisma.notification.findMany({ where, orderBy: oldestFirst, select: { id: true } });
  if (rows.length > 1) await prisma.notification.deleteMany({ where: { id: { in: rows.slice(1).map((r) => r.id) } } });
  if (rows.length > 0) await pushWishes(celebrantId, rows[0].id, link);
}
