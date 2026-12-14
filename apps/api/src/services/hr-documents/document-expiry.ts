/**
 * WHAT: HR document expiry (spec 3.5, 3.11; plan 3b D9, D10, D11): the Expiring view HR reads on People >
 * HR documents, and the daily reminder sweep (workers/hr-document-expiry.worker.ts) that tells a person, and
 * HR, that some documents expire soon.
 *
 * "TODAY" IS THE SERVER ZONE'S DAY: todayKeyFor(now, null, serverTimezone), the same day the 3a upload stamps
 * into a file name. Every day here is a YYYY-MM-DD compared with the shared pure helpers (hrDaysUntil,
 * expiryReminderDue, supersededHrDocumentIds), so the view, the sweep and the web badges mean one thing by
 * "expires in N days" as long as they all start from that same day.
 *
 * THE RULES:
 *   - ON FILE: owned (userId set; a policy file has none), not deleted, not purged, not REJECTED. PENDING
 *     counts: a renewal waiting for HR's check is still the copy the person handed in.
 *   - The owner is an active human (status ACTIVE, not deleted, not an AI agent): a leaver's passport is
 *     nobody's task. HrDocument has no relation to User (no FK, 1b D6), so the active humans are read first and the document queries filter on `userId IN`.
 *   - SUPERSEDED (D9, Review Focus 1): another on-file document of the same person and type with a strictly
 *     later expiresOn outdates the older one, wherever that later date falls (a renewed passport expiring in
 *     10 years is outside every window). ONE query over the candidates' people and types, filtered by the
 *     pure supersededHrDocumentIds. A superseded document is never reminded and never listed.
 *   - The Expiring view (D11) is an HR-side read: hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN, the 3a queue's
 *     code), hrDocumentListWhere ANDed in (a MEDICAL document is absent for a viewer without
 *     hr:documents:sensitive, not locked), the 3a view builder (buildHrDocumentViews), no module gate. Every
 *     filter is in SQL (active owners by `userId IN`, superseded ones by a groupBy on each person and type's
 *     latest on-file expiry), so no cap is spent on a row the view drops. Not paged (a cursor over grouped
 *     rows would be fragile): at most LIST_MAX items, `truncated` beyond that. ORDER: documents not yet expired
 *     first (nearest expiry first), then expired ones (most recently expired first), each half read by its own
 *     query, so long-expired documents can never fill the cap and push out the urgent coming ones. An item's expiryState is "expired" below 0 days left, else "soon" (a 60- or 90-day
 *     window lists documents the badges would call "ok": here they are all "coming up").
 *   - The sweep (D9) runs only while documents is enabled, and reads nothing beyond the status when it is
 *     not. Candidates expire in [today, today + 30] (the longest stage), nearest first, at most SWEEP_TAKE;
 *     the rest are reached on a later day (a missed day still sends the stage a document is now in). The
 *     stage is CLAIMED before any notice by a conditional updateMany on expiryRemindedDays (NULL or a larger
 *     stage) and the on-file conditions, so two sweeps at once (two replicas, a manual run) remind each
 *     document once: a lost notice is better than a repeated one. Only a count-1 claim is notified.
 *   - D10: one notice per person per run and one digest per HR recipient per run, never one per document.
 *     FIXED copy: never a type name, a date, a count, a document id or a file name (metadata {}). HR
 *     recipients are active humans holding, by their primary or a held role, ONE role granting both hr:view and hr:manage (can see AND act). A recipient who holds
 *     hr:documents:sensitive by neither is not told about MEDICAL documents: the claimed MEDICAL ones do not
 *     count for them, and when those were the only ones they get no notice at all (3a D7: a health document's
 *     existence must not leak through a count or a mail).
 *   - A failed claim or notice is logged by error code only and never stops the sweep.
 *   - Locks: each claim is one autocommit UPDATE of one HrDocument row, holding no other lock, so it can
 *     neither wait in a cycle with the 3a paths (type row, then User rows, then the document row) nor be
 *     held across a notice.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  HR_DOCUMENT_EXPIRY_STAGES,
  expiryReminderDue,
  hrDaysUntil,
  hrStrictObject,
  permissions,
  supersededHrDocumentIds,
  type HrDocumentExpiringWithin,
  type HrExpiringDocumentItem,
  type HrExpiringDocumentsView
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { todayKeyFor } from "../attendance-day-status.js";
import type { HrActor } from "../hr-change/registry.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { healthHrDocumentTypeIds, hrDocumentListWhere } from "./document-access.js";
import { HR_DOCUMENT_VIEW_SELECT, buildHrDocumentViews } from "./document.service.js";

const CATEGORY = "hr.document_expiring" satisfies NotificationCategory;
/** The Expiring view serves at most this many items (D11). */
const LIST_MAX = 500;
/** The sweep's candidates per org per run (D9). */
const SWEEP_TAKE = 5000;
/** HR digest recipients per run: a bound, not a policy (a workspace has a handful of hr:manage holders). */
const HR_RECIPIENTS_MAX = 200;
const LONGEST_STAGE = Math.max(...HR_DOCUMENT_EXPIRY_STAGES);
const LAST_STAGE = Math.min(...HR_DOCUMENT_EXPIRY_STAGES);
const DAY_MS = 86_400_000;

/** D10: fixed copy. The in-app link may carry a query; the email button (hrNotice) takes a plain /app path. */
const PERSON_NOTICE = {
  title: "Some of your HR documents expire soon",
  body: "Open My HR profile > Documents to see which ones and upload new copies.",
  link: "/app/profile/hr?tab=documents",
  emailPath: "/app/profile/hr"
} as const;
const HR_NOTICE = {
  title: "Some HR documents expire soon",
  body: "Open People > HR documents > Expiring to see which ones.",
  link: "/app/people/documents?view=expiring",
  emailPath: "/app/people/documents"
} as const;

const forbidden = () => new AppError(403, "You can't view expiring HR documents.", { code: "HR_DOCUMENT_QUEUE_FORBIDDEN" });

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
/** The server zone's day (the header's "today"). */
const serverToday = (now: Date) => todayKeyFor(now, null, serverTimezone);
/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
/** A YYYY-MM-DD as the @db.Date value Prisma compares with. */
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const addDays = (day: string, n: number) => dateKey(new Date(atDay(day).getTime() + n * DAY_MS));
const lower = (id: string) => id.toLowerCase();

/** On file (header): owned, not deleted, not purged, not REJECTED. */
const ON_FILE: Prisma.HrDocumentWhereInput = { userId: { not: null }, deletedAt: null, purgedAt: null, status: { not: "REJECTED" } };

const ACTIVE_HUMAN: Prisma.UserWhereInput = { status: "ACTIVE", deletedAt: null, isAgent: false };

/** Every active human (the only owners whose documents count), by lower-cased id (ids compare case-insensitively, as
 *  the database does). Read first, so the document queries filter on `userId IN (...)` and never spend a cap on a
 *  leaver's rows. */
async function activeHumans(): Promise<Map<string, { id: string; name: string }>> {
  const rows = await prisma.user.findMany({ where: ACTIVE_HUMAN, select: { id: true, name: true } });
  return new Map(rows.map((r) => [lower(r.id), r]));
}

/** The superseded ones among `docs` (D9), in ONE read of the on-file dated documents of the same people and types. */
async function supersededAmong(docs: readonly { userId: string | null; typeId: string }[]): Promise<Set<string>> {
  const userIds = [...new Set(docs.flatMap((d) => (d.userId ? [d.userId] : [])))];
  if (userIds.length === 0) return new Set();
  const typeIds = [...new Set(docs.map((d) => d.typeId))];
  const rows = await prisma.hrDocument.findMany({
    where: { AND: [ON_FILE, { userId: { in: userIds } }, { typeId: { in: typeIds } }, { expiresOn: { not: null } }] },
    select: { id: true, userId: true, typeId: true, expiresOn: true }
  });
  return supersededHrDocumentIds(
    rows.flatMap((r) => (r.userId && r.expiresOn ? [{ id: r.id, userId: lower(r.userId), typeId: lower(r.typeId), expiresOn: dateKey(r.expiresOn) }] : []))
  );
}

/* ------------------------------------------------------------------ *
 * The Expiring view (D11)
 * ------------------------------------------------------------------ */

// validate() discards its parse, so a query string arrives as text. hrStrictObject: fixed messages only.
const expiringQuery = hrStrictObject({ within: z.enum(["30", "60", "90"], "Choose 30, 60 or 90 days.").optional() });

/** hr:view (403 HR_DOCUMENT_QUEUE_FORBIDDEN). query { within?: "30"|"60"|"90" } strict (default 30). D11: on-file, owned by an active human,
 *  not superseded, expiresOn <= today + within (expired included), hrDocumentListWhere ANDed in; not-yet-expired first (expiresOn
 *  ascending), then expired (most recently expired first), id within a day; at most 500 (truncated). Each item = the 3a queue item + expiryState + daysLeft. No module gate. */
export async function listExpiringHrDocuments(actor: HrActor, query: unknown): Promise<HrExpiringDocumentsView> {
  if (!holds(actor, permissions.HR_VIEW)) throw forbidden();
  const q = expiringQuery.parse(query ?? {});
  const within = Number(q.within ?? "30") as HrDocumentExpiringWithin;
  const today = serverToday(new Date());
  const [healthIds, humans, status] = await Promise.all([healthHrDocumentTypeIds(prisma), activeHumans(), getHrmsStatus()]);
  const listWhere = hrDocumentListWhere(actor, healthIds);
  // Every filter in SQL, so no cap is spent on a row the view would drop. Combined through AND only
  // (document-access.ts): the notIn on MEDICAL types can never be replaced.
  const scope: Prisma.HrDocumentWhereInput = { AND: [ON_FILE, { userId: { in: [...humans.values()].map((h) => h.id) } }, { expiresOn: { not: null } }, listWhere] };
  // Not superseded (D9): a document is listed only when its date is its person and type's LATEST on-file expiry, and that
  // latest date is within the window. A renewed passport's group has its latest date years away, so the old copy is never read.
  // Coming (expiresOn >= today, nearest first) fills the cap first; expired ones (most recently expired first) get what is left.
  const todayAt = atDay(today);
  const coming = await latestExpiries(scope, { gte: todayAt, lte: atDay(addDays(today, within)) }, "asc", LIST_MAX + 1);
  const room = Math.max(0, LIST_MAX - coming.length);
  const expired = await latestExpiries(scope, { lt: todayAt }, "desc", room + 1);
  const comingRows = await latestRows(scope, coming, "asc");
  const expiredRows = comingRows.length > LIST_MAX ? [] : await latestRows(scope, expired.slice(0, room), "desc");
  const rows = [...comingRows, ...expiredRows];
  const built = await buildHrDocumentViews(actor, rows.slice(0, LIST_MAX), "hr", status.enabled.documents);
  const items: HrExpiringDocumentItem[] = built.flatMap((b) => {
    if (b.view.expiresOn === null) return [];
    const daysLeft = hrDaysUntil(b.view.expiresOn, today);
    return [{ ...b.view, subject: b.subject, expiryState: daysLeft < 0 ? "expired" : "soon", daysLeft }];
  });
  return { within, items, truncated: coming.length > LIST_MAX || expired.length > room || rows.length > LIST_MAX };
}

type LatestExpiry = { userId: string; typeId: string; expiresOn: Date };

/** D9 + D11: each person and type's LATEST on-file expiry within `range` (so a superseded copy is never read), ordered by that date. */
async function latestExpiries(scope: Prisma.HrDocumentWhereInput, range: Prisma.DateTimeFilter<"HrDocument">, dir: "asc" | "desc", take: number): Promise<LatestExpiry[]> {
  const groups = await prisma.hrDocument.groupBy({
    by: ["userId", "typeId"],
    where: scope,
    _max: { expiresOn: true },
    having: { expiresOn: { _max: range } },
    orderBy: { _max: { expiresOn: dir } },
    take
  });
  return groups.flatMap((g) => (g.userId && g._max.expiresOn ? [{ userId: g.userId, typeId: g.typeId, expiresOn: g._max.expiresOn }] : []));
}

/** The documents on those latest dates, in the given date order (id within a day), at most LIST_MAX + 1. */
async function latestRows(scope: Prisma.HrDocumentWhereInput, latest: readonly LatestExpiry[], dir: "asc" | "desc") {
  if (latest.length === 0) return [];
  return prisma.hrDocument.findMany({
    where: { AND: [scope, { OR: [...latest] }] },
    orderBy: [{ expiresOn: dir }, { id: "asc" }],
    take: LIST_MAX + 1,
    select: HR_DOCUMENT_VIEW_SELECT
  });
}

/* ------------------------------------------------------------------ *
 * The reminder sweep (D9, D10)
 * ------------------------------------------------------------------ */

/** D9: claims `stage` for one document, at most once across every sweep. A failure is logged by id and code: false. */
async function claimStage(documentId: string, stage: number): Promise<boolean> {
  try {
    const { count } = await prisma.hrDocument.updateMany({
      where: { AND: [ON_FILE, { id: documentId }, { OR: [{ expiryRemindedDays: null }, { expiryRemindedDays: { gt: stage } }] }] },
      data: { expiryRemindedDays: stage }
    });
    return count === 1;
  } catch (error) {
    console.error(`[hr-document-expiry] claiming a reminder failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** One fixed-copy notice (D10), in-app and email. Never throws: a failure is logged by error code only. */
async function sendNotice(recipient: { id: string; name: string }, copy: typeof PERSON_NOTICE | typeof HR_NOTICE): Promise<boolean> {
  try {
    await dispatchNotification({
      userId: recipient.id,
      category: CATEGORY,
      title: copy.title,
      body: copy.body,
      link: copy.link,
      // Nothing: this metadata is kept in EmailLog, where an id or a count would say what a person was told about.
      metadata: {},
      email: {
        templateKey: CATEGORY,
        vars: { name: recipient.name, subject: copy.title, message: copy.body },
        fallback: { subject: copy.title, html: templates.hrNotice({ name: recipient.name, subject: copy.title, message: copy.body, path: copy.emailPath }) }
      }
    });
    return true;
  } catch (error) {
    console.error(`[hr-document-expiry] an expiry notice failed: ${errorCodeOf(error)}`);
    return false;
  }
}

const grants = (key: string): Prisma.RoleWhereInput => ({ permissions: { some: { permission: { key } } } });
/** Users holding a role matching `role`, as their primary or a held role. */
function holdsRoleWhere(role: Prisma.RoleWhereInput): Prisma.UserWhereInput {
  return { OR: [{ role }, { userRoles: { some: { role } } }] };
}
/** The digest's recipients hold ONE role that can see AND act (hr:view and hr:manage), as approveRoleWhere in
 *  hr-change.service.ts: someone who could act but not open the Expiring view is told nothing. */
const HR_DIGEST_ROLE: Prisma.RoleWhereInput = { AND: [grants(permissions.HR_MANAGE), grants(permissions.HR_VIEW)] };

/** D10: the HR digest. Every hr:manage holder whose visible claimed count is above 0 (MEDICAL ones count only for a holder of
 *  hr:documents:sensitive) gets one notice. Returns how many were sent. */
async function noticeHr(claimed: readonly { typeId: string }[]): Promise<number> {
  const recipients = await prisma.user.findMany({
    where: { AND: [ACTIVE_HUMAN, holdsRoleWhere(HR_DIGEST_ROLE)] },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
    take: HR_RECIPIENTS_MAX
  });
  if (recipients.length === 0) return 0;
  const health = new Set((await healthHrDocumentTypeIds(prisma)).map(lower));
  const healthClaimed = claimed.filter((c) => health.has(lower(c.typeId))).length;
  const others = claimed.length - healthClaimed;
  // Only when a MEDICAL document was claimed does it matter who holds the documents key.
  const withKey =
    healthClaimed === 0
      ? null
      : new Set(
          (
            await prisma.user.findMany({
              where: { AND: [{ id: { in: recipients.map((r) => r.id) } }, holdsRoleWhere(grants(permissions.HR_DOCUMENTS_SENSITIVE))] },
              select: { id: true }
            })
          ).map((r) => lower(r.id))
        );
  let sent = 0;
  for (const r of recipients) {
    const visible = withKey === null || withKey.has(lower(r.id)) ? claimed.length : others;
    if (visible > 0 && (await sendNotice(r, HR_NOTICE))) sent++;
  }
  return sent;
}

/** One org's sweep (D9, D10). Returns { claimed, personNotices, hrNotices }. Zero and no reads beyond the status when documents is off.
 *  Candidates: on-file, owner active, expiresOn in [today, today+30], take 5000; superseded ones via ONE query over the candidates'
 *  (userId, typeId) pairs. Per candidate with expiryReminderDue(...) !== null: updateMany WHERE id AND (expiryRemindedDays IS NULL OR
 *  expiryRemindedDays > stage) SET expiryRemindedDays = stage; only a count-1 claim is notified. Then one person notice per subject and one
 *  HR notice per hr:manage holder whose visible claimed count > 0 (MEDICAL claimed ones count only for holders of hr:documents:sensitive). */
export async function runHrDocumentExpiryReminders(now: Date = new Date()): Promise<{ claimed: number; personNotices: number; hrNotices: number }> {
  const none = { claimed: 0, personNotices: 0, hrNotices: 0 };
  if (!(await getHrmsStatus()).enabled.documents) return none;
  const today = serverToday(now);
  const owners = await activeHumans();
  const rows = await prisma.hrDocument.findMany({
    where: {
      AND: [
        ON_FILE,
        { userId: { in: [...owners.values()].map((h) => h.id) } },
        { expiresOn: { gte: atDay(today), lte: atDay(addDays(today, LONGEST_STAGE)) } },
        // Already reminded at the last stage: nothing more is ever due, so it never uses up SWEEP_TAKE.
        { OR: [{ expiryRemindedDays: null }, { expiryRemindedDays: { gt: LAST_STAGE } }] }
      ]
    },
    orderBy: [{ expiresOn: "asc" }, { id: "asc" }],
    take: SWEEP_TAKE,
    select: { id: true, userId: true, typeId: true, expiresOn: true, expiryRemindedDays: true }
  });
  if (rows.length === 0) return none;
  const live = rows.filter((r) => r.userId !== null && owners.has(lower(r.userId)));
  const superseded = await supersededAmong(live);

  const claimed: { owner: { id: string; name: string }; typeId: string }[] = [];
  for (const row of live) {
    const owner = row.userId ? owners.get(lower(row.userId)) : undefined;
    if (!owner || !row.expiresOn || superseded.has(row.id)) continue;
    const stage = expiryReminderDue(hrDaysUntil(dateKey(row.expiresOn), today), row.expiryRemindedDays);
    if (stage !== null && (await claimStage(row.id, stage))) claimed.push({ owner, typeId: row.typeId });
  }
  if (claimed.length === 0) return none;

  // One notice per person, however many of their documents were claimed.
  const people = new Map(claimed.map((c) => [lower(c.owner.id), c.owner]));
  let personNotices = 0;
  for (const person of people.values()) if (await sendNotice(person, PERSON_NOTICE)) personNotices++;
  const hrNotices = await noticeHr(claimed);
  return { claimed: claimed.length, personNotices, hrNotices };
}
