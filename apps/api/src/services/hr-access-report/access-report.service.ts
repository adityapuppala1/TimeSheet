/**
 * HRMS phase 8 (spec section 7, phase 8 item 1; plan 8 D1-D7): the data access log. Who revealed, opened or exported whose
 * personal data, when, and from which IP address.
 *
 * WHAT IT READS: AuditLog only, through ONE where, always ANDed together in the database query:
 *   - `action IN (...)`: the D2 allowlist (access-actions.ts), narrowed (never widened) by the caller's category;
 *   - `createdAt` inside the chosen range: whole days in the SERVER zone (plan 5 D15), at most 366 days, 30 by default;
 *   - the optional actor and subject filters (the subject: metadata.subjectUserId, and the person's converted candidate
 *     records for a document open; workspace-wide and log rows have no subject, so they drop out);
 *   - the keyset cursor over (createdAt desc, id desc);
 *   - hrAuditWhere(the caller's keys, the caller's id, the caller's own exit and retention case ids) (D5): the Audit log page's
 *     rule, so the plan 5 and 6 "own hidden" rules hold here too (an HR_ADMIN never sees a reveal about their own pending
 *     termination) and document rows still need hr:documents:sensitive.
 *   - gap fix A4: no row whose subject is the caller (metadata.subjectUserId, or metadata.preJoinerId of the caller's own
 *     converted candidate record), whatever `own` says; other admins still see them. Written NULL-safe: a row WITHOUT the path
 *     (a workspace file, this log's own rows) is kept, never dropped by NOT(NULL) (callerSubjectHidden).
 * Paging never counts a row the caller may not see: every security rule is in that where.
 *
 * OWN DATA (D3) is the one rule applied after the read: "the actor is the subject" compares a column with a JSON path, which a
 * Prisma where cannot express. It is a display preference (own=exclude, the default, hides people's own downloads; the
 * caller may include them), never a visibility rule, so filtering it in memory hides nothing the caller may not see. The scan
 * is bounded: a page reads at most HR_ACCESS_LOG_SCAN_CAP rows, so a page can come back short, even empty, with a next cursor.
 *
 * WHAT A ROW CARRIES (D3): access-actions.ts builds the label and the detail from closed label maps; names come from the user,
 * pre-joiner and document type tables. Never a value, a free text, or a shown id. The raw metadata never leaves this file, and
 * neither does the raw user agent: a row carries only its decoded device ("Chrome on Windows 10/11", gap fix A1).
 *
 * THE LOG RECORDS ITS OWN USE (D7): hr.access_log_viewed once per first page (no cursor) and hr.access_log_exported per file,
 * with the range, the category, the own mode, the filters as filter* keys (never subjectUserId: the own-row rule and the subject
 * filter would read a filter as an access to that person) and, for a file, its row count and sha256. Written after the read
 * succeeds and before anything is returned: a look that cannot be recorded does not happen.
 *
 * Gate (hr:config AND hr:view, no module gate, D1) is the route's (controllers/hr-access-report.controller.ts). Nothing AI,
 * search or analytics imports this folder (hr-documents-ai-boundary.test.ts), and Ask AI's audit tool drops every action here
 * (askAiAuditExclusion, D8).
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  HR_ACCESS_LOG_CURSOR_MESSAGE,
  HR_ACCESS_LOG_DEFAULT_DAYS,
  HR_ACCESS_LOG_EXPORT_MAX_ROWS,
  HR_ACCESS_LOG_FILTER_MESSAGE,
  HR_ACCESS_LOG_MAX_RANGE_DAYS,
  HR_ACCESS_LOG_PAGE_SIZE,
  HR_ACCESS_LOG_RANGE_MESSAGE,
  HR_ACCESS_LOG_TOO_MANY_MESSAGE,
  HR_UNKNOWN_KEY_MESSAGE,
  hrAccessLogExportQuerySchema,
  hrAccessLogQuerySchema,
  type HrAccessLogExportQuery,
  type HrAccessLogPage,
  type HrAccessLogRow,
  type HrAccessLogSubject
} from "@timesheet/shared";
import type { ZodType } from "zod";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrAuditWhere } from "../../utils/hr-audit-visibility.js";
import { zonedParts, zonedWallTimeToUtc } from "../../utils/recipient-time.js";
import { parseUserAgent } from "../../utils/user-agent.js";
import { audit } from "../audit.service.js";
import { loadHrOwnAuditRefs } from "../hr-export/subject-audit.js";
import {
  HR_ACCESS_LOG_CANDIDATE_ACTIONS,
  accessLogActionOf,
  accessLogActionsIn,
  accessLogDetailOf,
  metaPersonId,
  metaRows,
  type AuditMetadata,
  type HrAccessLogAction
} from "./access-actions.js";
import { buildHrAccessLogCsv } from "./access-report-csv.js";

/** Rows read per batch while own rows are being skipped. */
export const HR_ACCESS_LOG_SCAN_BATCH = 200;
/** The most rows one page reads (own=exclude); past it the page ends early with a cursor. */
export const HR_ACCESS_LOG_SCAN_CAP = 2000;
/** The most rows the CSV reads to count what own=exclude keeps; past it the file is refused as too many. */
export const HR_ACCESS_LOG_EXPORT_SCAN_MAX = 50_000;
const EXPORT_BATCH = 1000;

/** The audit entity of the log's own rows (an Hr* name, so Ask AI's table rule drops them too). */
export const HR_ACCESS_LOG_ENTITY = "HrAccessLog";
const DELETED_USER = "Deleted user";
const FORMER_CANDIDATE = "Former candidate";
const DAY_MS = 86_400_000;
const ID_SHAPE = /^[A-Za-z0-9_-]{1,191}$/;
const ISO_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The caller as the route hands it over (HrActor's shape): the gate already checked hr:config + hr:view. */
export interface HrAccessLogCaller {
  id: string;
  permissions: readonly string[];
  ip?: string | null;
}

export interface HrAccessLogCsvFile {
  filename: string;
  body: Buffer;
  rows: number;
  sha256: string;
}

const rangeInvalid = () => new AppError(422, HR_ACCESS_LOG_RANGE_MESSAGE, { code: "HR_ACCESS_LOG_RANGE_INVALID" });
const cursorInvalid = () => new AppError(422, HR_ACCESS_LOG_CURSOR_MESSAGE, { code: "HR_ACCESS_LOG_CURSOR_INVALID" });
const tooMany = () => new AppError(422, HR_ACCESS_LOG_TOO_MANY_MESSAGE, { code: "HR_ACCESS_LOG_TOO_MANY" });

/* ------------------------------------------------------------------ *
 * The query
 * ------------------------------------------------------------------ */

/** Strict parse; each refusal is fixed text under its own code (a bad date: the range copy; a bad cursor: the cursor copy). */
function parseQuery<T>(schema: ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const key = issue?.path?.[0];
  if (key === "from" || key === "to") throw rangeInvalid();
  if (key === "cursor") throw cursorInvalid();
  const message = issue?.code === "unrecognized_keys" ? HR_UNKNOWN_KEY_MESSAGE : issue?.message || HR_ACCESS_LOG_FILTER_MESSAGE;
  throw new AppError(422, message, { code: "HR_ACCESS_LOG_INVALID" });
}

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);

interface ResolvedRange {
  from: string;
  to: string;
  gte: Date;
  lt: Date;
}

/** D4: server-zone days; one end alone fills the other; from <= to; at most 366 days, both ends included. */
export function resolveHrAccessLogRange(query: { from?: string; to?: string }, now: Date): ResolvedRange {
  const today = zonedParts(now, null, serverTimezone).dateKey;
  const to = query.to ?? today;
  const from = query.from ?? addDays(to, -(HR_ACCESS_LOG_DEFAULT_DAYS - 1));
  if (from > to || addDays(from, HR_ACCESS_LOG_MAX_RANGE_DAYS - 1) < to) throw rangeInvalid();
  return {
    from,
    to,
    gte: zonedWallTimeToUtc(from, 0, 0, null, serverTimezone),
    lt: zonedWallTimeToUtc(addDays(to, 1), 0, 0, null, serverTimezone)
  };
}

interface CursorPosition {
  at: Date;
  id: string;
}

export function encodeHrAccessLogCursor(position: CursorPosition): string {
  return Buffer.from(JSON.stringify({ t: position.at.toISOString(), i: position.id }), "utf8").toString("base64url");
}

/** Opaque base64url JSON { t: ISO instant, i: row id }, validated field by field; anything else is the cursor refusal. */
function decodeCursor(cursor: string): CursorPosition {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw cursorInvalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw cursorInvalid();
  const { t, i, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof t !== "string" || typeof i !== "string" || !ISO_SHAPE.test(t) || !ID_SHAPE.test(i)) throw cursorInvalid();
  const at = new Date(t);
  if (Number.isNaN(at.getTime())) throw cursorInvalid();
  return { at, id: i };
}

/* ------------------------------------------------------------------ *
 * The where
 * ------------------------------------------------------------------ */

const metadataEquals = (key: string, value: string): Prisma.AuditLogWhereInput => ({ metadata: { path: `$.${key}`, equals: value } });

/** The person's own (converted) candidate records. */
const candidateIdsOf = async (userId: string) => (await prisma.hrPreJoiner.findMany({ where: { userId }, select: { id: true } })).map((p) => p.id);

/** D4: rows about the person: metadata.subjectUserId, or a document or details open of one of their (converted) candidate
 *  records. */
async function subjectWhere(subjectUserId: string): Promise<Prisma.AuditLogWhereInput> {
  const preJoinerIds = await candidateIdsOf(subjectUserId);
  return {
    OR: [
      metadataEquals("subjectUserId", subjectUserId),
      ...preJoinerIds.map((id) => ({ AND: [{ action: { in: [...HR_ACCESS_LOG_CANDIDATE_ACTIONS] } }, metadataEquals("preJoinerId", id)] }))
    ]
  };
}

/**
 * Gap fix A4: "the metadata path `key` is not `value`", NULL-safe. `JSON_EXTRACT(...) IS NULL` (Prisma.DbNull on a path,
 * pinned as real SQL by the integration tier) is TRUE exactly for a row without the path, so such a row is kept; a bare
 * NOT(equals) would compare NULL and drop it for every caller.
 */
const metadataNot = (key: string, value: string): Prisma.AuditLogWhereInput => ({
  OR: [{ metadata: { path: `$.${key}`, equals: Prisma.DbNull } }, { NOT: metadataEquals(key, value) }]
});

/** Gap fix A4: no row whose subject is the caller (their user id, or one of their converted candidate records). */
function callerSubjectHidden(callerId: string, callerCandidateIds: readonly string[]): Prisma.AuditLogWhereInput[] {
  return [metadataNot("subjectUserId", callerId), ...callerCandidateIds.map((id) => metadataNot("preJoinerId", id))];
}

async function baseWhere(caller: HrAccessLogCaller, query: HrAccessLogExportQuery, range: ResolvedRange): Promise<Prisma.AuditLogWhereInput> {
  const [own, callerCandidateIds] = await Promise.all([loadHrOwnAuditRefs(caller.id), candidateIdsOf(caller.id)]);
  const clauses: Prisma.AuditLogWhereInput[] = [{ action: { in: accessLogActionsIn(query.category) } }, { createdAt: { gte: range.gte, lt: range.lt } }];
  if (query.actorId) clauses.push({ actorId: query.actorId });
  if (query.subjectUserId) clauses.push(await subjectWhere(query.subjectUserId));
  // D5: the caller's own visibility, exactly as the Audit log page applies it.
  clauses.push(hrAuditWhere(caller.permissions, caller.id, own));
  // Gap fix A4: and never a row about the caller's own data, here (the Audit log page keeps its own rules).
  clauses.push(...callerSubjectHidden(caller.id, callerCandidateIds));
  return { AND: clauses };
}

const after = (base: Prisma.AuditLogWhereInput, position: CursorPosition | null): Prisma.AuditLogWhereInput =>
  position ? { AND: [base, { OR: [{ createdAt: { lt: position.at } }, { createdAt: position.at, id: { lt: position.id } }] }] } : base;

const ROW_SELECT = { id: true, actorId: true, actorType: true, actorLabel: true, action: true, metadata: true, ipAddress: true, userAgent: true, createdAt: true } as const;
const NEWEST_FIRST: Prisma.AuditLogOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

interface RawRow {
  id: string;
  actorId: string | null;
  actorType: string;
  actorLabel: string | null;
  action: string;
  metadata: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}

async function readBatch(where: Prisma.AuditLogWhereInput, take: number): Promise<RawRow[]> {
  return (await prisma.auditLog.findMany({ where, orderBy: NEWEST_FIRST, take, select: ROW_SELECT })) as RawRow[];
}

const metaOf = (row: RawRow): AuditMetadata => (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? (row.metadata as Record<string, unknown>) : null);
const lower = (id: string) => id.toLowerCase();

/** D3: the actor is the subject (the id column's collation: case-insensitive). */
function isOwnRow(row: RawRow): boolean {
  const subject = metaPersonId(metaOf(row), "subjectUserId");
  return row.actorType === "USER" && !!row.actorId && !!subject && lower(row.actorId) === lower(subject);
}

/* ------------------------------------------------------------------ *
 * The views
 * ------------------------------------------------------------------ */

const unique = (values: Array<string | null>) => [...new Set(values.filter((v): v is string => !!v))];

/** One opaque key per row: not the audit row's id. */
const rowKey = (id: string) => createHash("sha256").update(`hr-access-log:${id}`).digest("base64url").slice(0, 22);

async function viewsOf(rows: readonly RawRow[]): Promise<HrAccessLogRow[]> {
  const docRows = rows.filter((r) => r.action === "hr.document_viewed");
  const candidateRows = rows.filter((r) => (HR_ACCESS_LOG_CANDIDATE_ACTIONS as readonly string[]).includes(r.action));
  const preJoinerIds = unique(candidateRows.map((r) => (metaPersonId(metaOf(r), "subjectUserId") ? null : metaPersonId(metaOf(r), "preJoinerId"))));
  const documentIds = unique(docRows.map((r) => metaPersonId(metaOf(r), "documentId")));
  const [preJoiners, documents] = await Promise.all([
    preJoinerIds.length ? prisma.hrPreJoiner.findMany({ where: { id: { in: preJoinerIds } }, select: { id: true, name: true, erasedAt: true, userId: true } }) : [],
    documentIds.length ? prisma.hrDocument.findMany({ where: { id: { in: documentIds } }, select: { id: true, typeId: true } }) : []
  ]);
  const typeIds = unique(documents.map((d) => d.typeId));
  const types = typeIds.length ? await prisma.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true } }) : [];
  const userIds = unique([
    ...rows.map((r) => (r.actorType === "USER" ? r.actorId : null)),
    ...rows.map((r) => metaPersonId(metaOf(r), "subjectUserId")),
    ...preJoiners.map((p) => p.userId)
  ]);
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];

  const userBy = new Map(users.map((u) => [lower(u.id), u]));
  const preJoinerBy = new Map(preJoiners.map((p) => [lower(p.id), p]));
  const typeNameBy = new Map(types.map((t) => [lower(t.id), t.name]));
  const docTypeBy = new Map(documents.map((d) => [lower(d.id), typeNameBy.get(lower(d.typeId)) ?? null]));

  const person = (id: string): HrAccessLogSubject => {
    const user = userBy.get(lower(id));
    return user ? { kind: "person", userId: user.id, name: user.name, linkable: true } : { kind: "person", userId: id, name: DELETED_USER, linkable: false };
  };

  const subjectOf = (row: RawRow, action: HrAccessLogAction): HrAccessLogSubject => {
    const info = accessLogActionOf(action)!;
    const meta = metaOf(row);
    const subjectUserId = metaPersonId(meta, "subjectUserId");
    switch (info.subjectFrom) {
      case "subjectUserId":
        if (subjectUserId) return person(subjectUserId);
        // A workspace-scope request (a payroll month re-open) is about everyone, and so is a list of salaries.
        return action === "hr.change_revealed" || action === "hr.salary_list_viewed" ? { kind: "workspace", rows: null } : { kind: "none" };
      case "documentOwner": {
        if (subjectUserId) return person(subjectUserId);
        const preJoinerId = metaPersonId(meta, "preJoinerId");
        if (!preJoinerId) return { kind: "none" };
        const candidate = preJoinerBy.get(lower(preJoinerId));
        if (candidate?.userId) return person(candidate.userId);
        if (!candidate || candidate.erasedAt) return { kind: "candidate", name: FORMER_CANDIDATE };
        return { kind: "candidate", name: candidate.name };
      }
      case "workspace":
        return { kind: "workspace", rows: metaRows(meta) };
      case "none":
        return { kind: "none" };
    }
  };

  const actorOf = (row: RawRow): HrAccessLogRow["actor"] => {
    if (row.actorType !== "USER") return { userId: null, name: row.actorLabel || "System" };
    const user = row.actorId ? userBy.get(lower(row.actorId)) : undefined;
    return user ? { userId: user.id, name: user.name } : { userId: null, name: DELETED_USER };
  };

  return rows.flatMap((row): HrAccessLogRow[] => {
    const info = accessLogActionOf(row.action);
    // Defence in depth: the where already allows only these actions.
    if (!info) return [];
    const action = row.action as HrAccessLogAction;
    const documentId = action === "hr.document_viewed" ? metaPersonId(metaOf(row), "documentId") : null;
    return [
      {
        key: rowKey(row.id),
        at: row.createdAt.toISOString(),
        actor: actorOf(row),
        category: info.category,
        label: info.label,
        subject: subjectOf(row, action),
        detail: accessLogDetailOf(action, metaOf(row), documentId ? (docTypeBy.get(lower(documentId)) ?? null) : null),
        sensitive: info.sensitive,
        holds: info.holds ?? null,
        ownData: isOwnRow(row),
        ip: row.ipAddress || null,
        // Gap fix A1: decoded here, never sent raw (the session panel's rule, utils/user-agent.ts).
        device: row.userAgent ? parseUserAgent(row.userAgent).label : null
      }
    ];
  });
}

/* ------------------------------------------------------------------ *
 * The self-audit (D7)
 * ------------------------------------------------------------------ */

function selfAuditMeta(query: HrAccessLogExportQuery, range: ResolvedRange): Record<string, string> {
  return {
    from: range.from,
    to: range.to,
    category: query.category ?? "ALL",
    own: query.own,
    ...(query.actorId ? { filterActorId: query.actorId } : {}),
    ...(query.subjectUserId ? { filterSubjectUserId: query.subjectUserId } : {})
  };
}

const provenanceOf = (actor: HrAccessLogCaller) => (actor.ip ? { ipAddress: actor.ip } : undefined);

/* ------------------------------------------------------------------ *
 * GET /api/hr/access-report
 * ------------------------------------------------------------------ */

/** Adds the batch's kept rows to `kept` until it holds one more than a page; returns the last row read (null for none). */
function keepRows(batch: readonly RawRow[], kept: RawRow[], own: "exclude" | "include"): RawRow | null {
  let lastRead: RawRow | null = null;
  for (const row of batch) {
    if (kept.length > HR_ACCESS_LOG_PAGE_SIZE) break;
    lastRead = row;
    if (own === "include" || !isOwnRow(row)) kept.push(row);
  }
  return lastRead;
}

/** One page: newest first from `start`, own rows skipped unless included, at most HR_ACCESS_LOG_SCAN_CAP rows read. */
async function scanPage(base: Prisma.AuditLogWhereInput, start: CursorPosition | null, own: "exclude" | "include"): Promise<{ pageRows: RawRow[]; nextCursor: string | null }> {
  const kept: RawRow[] = [];
  let position = start;
  let lastRead: RawRow | null = null;
  let scanned = 0;
  let exhausted = false;
  const take = own === "include" ? HR_ACCESS_LOG_PAGE_SIZE + 1 : HR_ACCESS_LOG_SCAN_BATCH;
  while (kept.length <= HR_ACCESS_LOG_PAGE_SIZE && scanned < HR_ACCESS_LOG_SCAN_CAP) {
    const batch = await readBatch(after(base, position), take);
    scanned += batch.length;
    lastRead = keepRows(batch, kept, own) ?? lastRead;
    exhausted = batch.length < take;
    if (exhausted || !lastRead) break;
    position = { at: lastRead.createdAt, id: lastRead.id };
  }
  const pageRows = kept.slice(0, HR_ACCESS_LOG_PAGE_SIZE);
  if (kept.length > HR_ACCESS_LOG_PAGE_SIZE) {
    const last = pageRows.at(-1)!;
    return { pageRows, nextCursor: encodeHrAccessLogCursor({ at: last.createdAt, id: last.id }) };
  }
  // The scan cap ended the page before the range did: go on from the last row read.
  const nextCursor = !exhausted && lastRead ? encodeHrAccessLogCursor({ at: lastRead.createdAt, id: lastRead.id }) : null;
  return { pageRows, nextCursor };
}

export async function listHrAccessLog(actor: HrAccessLogCaller, rawQuery: unknown, now: Date = new Date()): Promise<HrAccessLogPage> {
  const query = parseQuery(hrAccessLogQuerySchema, rawQuery);
  const range = resolveHrAccessLogRange(query, now);
  const position = query.cursor ? decodeCursor(query.cursor) : null;
  const base = await baseWhere(actor, query, range);

  const { pageRows, nextCursor } = await scanPage(base, position, query.own);
  const rows = await viewsOf(pageRows);
  if (!query.cursor) await audit(actor.id, "hr.access_log_viewed", HR_ACCESS_LOG_ENTITY, undefined, selfAuditMeta(query, range), provenanceOf(actor));
  return { rows, nextCursor, from: range.from, to: range.to };
}

/* ------------------------------------------------------------------ *
 * GET /api/hr/access-report/export.csv
 * ------------------------------------------------------------------ */

/** Every matching row the caller keeps, newest first, or the TOO_MANY refusal: counted BEFORE any file is built (D6). */
async function exportRows(base: Prisma.AuditLogWhereInput, own: "exclude" | "include"): Promise<RawRow[]> {
  const total = await prisma.auditLog.count({ where: base });
  if (own === "include") {
    if (total > HR_ACCESS_LOG_EXPORT_MAX_ROWS) throw tooMany();
    return readBatch(base, HR_ACCESS_LOG_EXPORT_MAX_ROWS);
  }
  if (total > HR_ACCESS_LOG_EXPORT_SCAN_MAX) throw tooMany();
  const kept: RawRow[] = [];
  let position: CursorPosition | null = null;
  for (;;) {
    const batch = await readBatch(after(base, position), EXPORT_BATCH);
    for (const row of batch) if (!isOwnRow(row)) kept.push(row);
    if (kept.length > HR_ACCESS_LOG_EXPORT_MAX_ROWS) throw tooMany();
    if (batch.length < EXPORT_BATCH) return kept;
    const last = batch.at(-1)!;
    position = { at: last.createdAt, id: last.id };
  }
}

export async function exportHrAccessLog(actor: HrAccessLogCaller, rawQuery: unknown, now: Date = new Date()): Promise<HrAccessLogCsvFile> {
  const query = parseQuery(hrAccessLogExportQuerySchema, rawQuery);
  const range = resolveHrAccessLogRange(query, now);
  const base = await baseWhere(actor, query, range);
  const rows = await viewsOf(await exportRows(base, query.own));
  const body = Buffer.from(buildHrAccessLogCsv(rows), "utf8");
  const sha256 = createHash("sha256").update(body).digest("hex");
  await audit(actor.id, "hr.access_log_exported", HR_ACCESS_LOG_ENTITY, undefined, { ...selfAuditMeta(query, range), rows: rows.length, sha256 }, provenanceOf(actor));
  return { filename: `data-access-log-${range.from}-${range.to}.csv`, body, rows: rows.length, sha256 };
}
