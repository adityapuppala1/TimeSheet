/**
 * HRMS phase 6: the audit half of an erase (plan 6 D11; spec section 7 (2): "keeping a minimal audit stub with no PII").
 *
 * TWO SETS OF ROWS, never mixed (Task 5 review BLOCKER: a person's erase must not touch what they wrote about OTHERS).
 *   1. hrAuditRowsAboutSubjectWhere(userId, preJoinerIds, ownRowIds): every `hr.*` row ABOUT the person:
 *      - entity User with entityId = the person (hr.probation_confirmed, hr.probation_extended, hr.grant_rekeyed, ...);
 *      - metadata.subjectUserId = the person (the maker-checker rows, profile, documents, reviews, exits);
 *      - entity HrPreJoiner with entityId = a pre-joiner record of theirs, so rows written BEFORE joining (which carry
 *        only the preJoinerId, plan 4b) are reached through HrPreJoiner.userId: the caller resolves those ids;
 *      - entity <model> with entityId in the person's own rows of that model (`ownRowIds`: their runs, tasks,
 *        documents, exits, reviews, requests about them).
 *      A JSON comparison on a row without that path is NULL, and an OR of NULL with TRUE is TRUE, so a row is caught by
 *      any one branch. Exported for Task 6 (Download my data's HR history): it is the subject-only set.
 *   2. hrAuditRowsWrittenByWhere(actorIds): every `hr.*` row the person WROTE that still carries an IP address or a device
 *      (gap fix A1: AuditLog.userAgent). Only those are cleared (their network address is their personal data; an acceptance row carries it, D11). The
 *      metadata of these rows is about whoever they acted on (an approval, a confirmation note about someone else)
 *      and is never touched.
 *
 * WHAT HAPPENS. The row stays as a stub (action, entity, ids, time). From set 1 the metadata keys
 * HR_AUDIT_FREE_TEXT_KEYS lists for the row's action are removed key by key (free text a person typed, and the masked
 * values the maker-checker engine copies into its rows; not on a RETENTION_ERASE row, whose masks are fixed text). From
 * set 2 only the IP. AuditLog.before / after are never written by audit()/auditTx(), the only writers of hr.* rows
 * (hr-audit-scrub.test.ts scans them), so there is nothing there to clear.
 * hr-audit-scrub.test.ts also fails when an hr.* audit call writes a key that is neither an id, a code, a count, a day
 * or a field name, nor listed here: a new free-text key cannot be added without the erase knowing it.
 *
 * HOW. Rows are read in id-ordered pages and rewritten one by one with plain updates (no JSON_REMOVE): the same code
 * runs against MariaDB 10.4, MySQL 8 and the unit tests' in-memory tenant, and a row already scrubbed is read and left
 * alone, so the scrub is idempotent. No NOT over the JSON branch (NOT NULL is NULL in SQL and would drop rows): the
 * count de-duplicates by id instead. The caller's transaction holds the D14 locks; these are plain row updates.
 */
import type { Prisma } from "@prisma/client";
import { HR_AUDIT_PREFIX } from "../../utils/hr-audit-visibility.js";

/**
 * Per hr.* action, the metadata keys an erase removes. Everything else an hr.* row carries is an id, a code, a count, a
 * day or a field name (the source scan in hr-audit-scrub.test.ts keeps it that way).
 *   - hr.probation_confirmed.note, hr.probation_extended.reason: the 7.6 free text (plan 5 D4; the legacy extend reason);
 *   - hr.probation_confirmed.overrideReason: why an hr:approve holder confirmed without the extended final review (gap fix C5);
 *   - the engine's beforeMasked / afterMasked: masked values of the person's own data ("XXXX1234", a masked date).
 */
export const HR_AUDIT_FREE_TEXT_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "hr.probation_confirmed": Object.freeze(["note", "overrideReason"]),
  "hr.probation_extended": Object.freeze(["reason"]),
  "hr.change_requested": Object.freeze(["beforeMasked", "afterMasked"]),
  "hr.change_approved": Object.freeze(["beforeMasked", "afterMasked"]),
  "hr.change_expired": Object.freeze(["beforeMasked", "afterMasked"]),
  "hr.learning_attempt_given": Object.freeze(["reason"])
});

const PAGE = 500;
const EMPTY: Prisma.AuditLogWhereInput = { id: { in: [] } };
const HR_ROWS: Prisma.AuditLogWhereInput = { action: { startsWith: HR_AUDIT_PREFIX } };

/** Set 1: every hr.* audit row ABOUT the person (see the header). Matches nothing when given nothing. */
export function hrAuditRowsAboutSubjectWhere(userId: string | null, preJoinerIds: readonly string[], ownRowIds: Record<string, readonly string[]>): Prisma.AuditLogWhereInput {
  const branches: Prisma.AuditLogWhereInput[] = [];
  if (userId) branches.push({ entity: "User", entityId: userId }, { metadata: { path: "$.subjectUserId", equals: userId } });
  if (preJoinerIds.length > 0) branches.push({ entity: "HrPreJoiner", entityId: { in: [...preJoinerIds] } });
  for (const [entity, ids] of Object.entries(ownRowIds)) {
    if (ids.length > 0) branches.push({ entity, entityId: { in: [...ids] } });
  }
  if (branches.length === 0) return EMPTY;
  return { AND: [HR_ROWS, { OR: branches }] };
}

/** Set 2: every hr.* audit row these people WROTE that still has an IP address or a device (gap fix A1: the user agent);
 *  only those two are cleared. */
export function hrAuditRowsWrittenByWhere(actorIds: readonly string[]): Prisma.AuditLogWhereInput {
  if (actorIds.length === 0) return EMPTY;
  return { AND: [HR_ROWS, { actorId: { in: [...actorIds] } }, { OR: [{ ipAddress: { not: null } }, { userAgent: { not: null } }] }] };
}

interface ScrubRow {
  id: string;
  action: string;
  metadata: Prisma.JsonValue;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The scrubbed metadata of a row about the person, or undefined when nothing to remove. */
function scrubbedMetadata(row: ScrubRow): Prisma.InputJsonValue | undefined {
  if (!isObject(row.metadata)) return undefined;
  // The masks of a RETENTION_ERASE request are fixed text ("HR record"), not the person's data: left alone.
  if (row.metadata.kind === "RETENTION_ERASE") return undefined;
  const keys = HR_AUDIT_FREE_TEXT_KEYS[row.action] ?? [];
  if (!keys.some((k) => k in (row.metadata as Record<string, unknown>))) return undefined;
  return Object.fromEntries(Object.entries(row.metadata).filter(([k]) => !keys.includes(k))) as Prisma.InputJsonObject;
}

/** Pages through `where` by id; `fn` says whether it changed (or would change) the row. */
async function forEachRow(db: Prisma.TransactionClient, where: Prisma.AuditLogWhereInput, fn: (row: ScrubRow) => Promise<void>): Promise<void> {
  let afterId: string | null = null;
  for (;;) {
    const rows: ScrubRow[] = await db.auditLog.findMany({
      where: afterId === null ? where : { AND: [where, { id: { gt: afterId } }] },
      select: { id: true, action: true, metadata: true },
      orderBy: { id: "asc" },
      take: PAGE
    });
    for (const row of rows) await fn(row);
    if (rows.length < PAGE) return;
    afterId = rows[rows.length - 1].id;
  }
}

/** Set 1 narrowed to the actions that carry a listed key. */
const aboutWithText = (about: Prisma.AuditLogWhereInput): Prisma.AuditLogWhereInput => ({ AND: [about, { action: { in: Object.keys(HR_AUDIT_FREE_TEXT_KEYS) } }] });

/** How many rows a scrub would change (the preview's count): each row once, whichever set reaches it. */
export async function countHrAuditRowsToScrub(db: Prisma.TransactionClient, about: Prisma.AuditLogWhereInput, ipActorIds: readonly string[] = []): Promise<number> {
  const ids = new Set<string>();
  await forEachRow(db, aboutWithText(about), async (row) => {
    if (scrubbedMetadata(row) !== undefined) ids.add(row.id);
  });
  await forEachRow(db, hrAuditRowsWrittenByWhere(ipActorIds), async (row) => {
    ids.add(row.id);
  });
  return ids.size;
}

/** Removes the listed free-text keys from the rows ABOUT the person, and clears the IP of the rows the person WROTE
 *  (`ipActorIds`). Returns the rows changed; a second call changes nothing and returns 0. */
export async function scrubHrAuditRowsTx(tx: Prisma.TransactionClient, about: Prisma.AuditLogWhereInput, ipActorIds: readonly string[] = []): Promise<number> {
  const changed = new Set<string>();
  await forEachRow(tx, aboutWithText(about), async (row) => {
    const metadata = scrubbedMetadata(row);
    if (metadata === undefined) return;
    await tx.auditLog.update({ where: { id: row.id }, data: { metadata }, select: { id: true } });
    changed.add(row.id);
  });
  // Only the IP and the device: what these rows say about someone else stays exactly as written.
  await forEachRow(tx, hrAuditRowsWrittenByWhere(ipActorIds), async (row) => {
    await tx.auditLog.update({ where: { id: row.id }, data: { ipAddress: null, userAgent: null }, select: { id: true } });
    changed.add(row.id);
  });
  return changed.size;
}
