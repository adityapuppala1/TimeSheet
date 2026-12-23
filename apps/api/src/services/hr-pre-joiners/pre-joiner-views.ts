/**
 * WHAT: the pre-joiner read views (spec 3.6, 3.11 "People > Onboarding"; plan 4b Task 3, D1-D5, D12, D16, D18):
 * the Onboarding list, one pre-joiner's detail view, the seat headroom, and the one view builder every
 * pre-joiner write returns (built inside the write's transaction; Task 6's conversion uses it too).
 *
 * THE RULES:
 *   - Gates check permission KEYS, never role names: every read needs hr:view (403 HR_PRE_JOINER_FORBIDDEN).
 *     No module gate on a read (4a D12): the records stay readable while onboarding is off, but `can` is
 *     then all false.
 *   - D2, A NON-USER'S PERSONAL DATA: the personal email and phone are omitted by the tenant client
 *     (TENANT_CLIENT_OMIT). They are named in ONE select here, the detail view's (hrPreJoinerViewOf). Lists
 *     never read them, and nothing here logs or audits anything.
 *   - D5: the seat headroom is ADVISORY (a pre-joiner takes no seat). It is on the detail view while
 *     ACCEPTED, and served alone for the Onboarding banner. The plan's limit comes from the control plane:
 *     a write reads it BEFORE its transaction and passes it in, so the control plane is never called while
 *     the pre-joiner row is locked (the hrms-settings rule).
 *   - D16: "today" is the server zone's day (hrChecklistToday); every view carries joinState, daysToJoin
 *     and (WITHDRAWN only) retainUntil, so the web never reads the browser clock for these.
 *   - documentsToCheck counts PENDING, on-file pre-joiner documents through hrDocumentListWhere: a MEDICAL
 *     type's documents are not counted for a viewer without hr:documents:sensitive (3a D7).
 *   - No N+1: a list is one bounded query, then ONE batched read each for the managers, the sites, the
 *     joining checklists (OPEN, else the newest DONE; and their tasks, for progress), the MEDICAL type ids and the pending
 *     document counts.
 */
import type { Prisma } from "@prisma/client";
import {
  hrPreJoinerListQuerySchema,
  permissions,
  type EmploymentTypeKey,
  type HrChecklistProgress,
  type HrChecklistTaskStatus as SharedHrChecklistTaskStatus,
  type HrmsStatus,
  type HrPersonRef,
  type HrPreJoinerListStatus,
  type HrPreJoinerStatus as SharedHrPreJoinerStatus,
  type HrPreJoinerSummary,
  type HrPreJoinersPage,
  type HrPreJoinerView,
  type HrPreJoinerWithdrawReason as SharedHrPreJoinerWithdrawReason,
  type HrSeatHeadroomView
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrChecklistProgress } from "../hr-checklists/checklist-rules.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import type { HrActor } from "../hr-change/registry.js";
import { healthHrDocumentTypeIds, hrDocumentListWhere } from "../hr-documents/document-access.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { seatHeadroom, type SeatHeadroom } from "../seats.service.js";
import { HR_PRE_JOINER_SELECT, hrPreJoinerNotFound, type HrPreJoinerRow } from "./pre-joiner-lock.js";
import { hrPreJoinerJoinState, hrPreJoinerRetainUntil, hrPreJoinerTransition, hrSeatHeadroomView, type HrPreJoinerAction } from "./pre-joiner-rules.js";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const TAKE_DEFAULT = 25;
const OPEN_STATUSES = ["OFFERED", "ACCEPTED"] as const;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const lower = (id: string) => id.toLowerCase();
/** A @db.Date column as its day key (Prisma returns it at UTC midnight). */
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a name, an email or an id)
 * ------------------------------------------------------------------ */

const readForbidden = () => new AppError(403, "You can't view joiners.", { code: "HR_PRE_JOINER_FORBIDDEN" });
const cursorInvalid = () => new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });

/* ------------------------------------------------------------------ *
 * Rows (the select, HrPreJoinerRow and the 404 live in the leaf pre-joiner-lock.ts)
 * ------------------------------------------------------------------ */


/** The lookups a summary reads from: ONE batched read each (loadLookups). All keyed by lower-cased id. */
interface Lookups {
  managers: ReadonlyMap<string, HrPersonRef>;
  sites: ReadonlyMap<string, { id: string; name: string }>;
  /** By pre-joiner: the OPEN joining checklist, else the newest DONE one, and its progress. */
  checklists: ReadonlyMap<string, { runId: string; progress: HrChecklistProgress }>;
  /** By pre-joiner: PENDING on-file documents this viewer may see. */
  toCheck: ReadonlyMap<string, number>;
}

const idsOf = (values: Iterable<string | null>) => [...new Set([...values].filter((v): v is string => v !== null))];

async function loadManagers(db: Prisma.TransactionClient, rows: readonly HrPreJoinerRow[]): Promise<Map<string, HrPersonRef>> {
  const ids = idsOf(rows.map((r) => r.managerId));
  if (ids.length === 0) return new Map();
  const found = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, avatarUrl: true } });
  return new Map(found.map((u) => [lower(u.id), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
}

async function loadSites(db: Prisma.TransactionClient, rows: readonly HrPreJoinerRow[]): Promise<Map<string, { id: string; name: string }>> {
  const ids = idsOf(rows.map((r) => r.siteId));
  if (ids.length === 0) return new Map();
  const found = await db.attendanceSite.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  return new Map(found.map((s) => [lower(s.id), { id: s.id, name: s.name }]));
}

/** The joining checklist of each pre-joiner, the one conversion would move (pre-joiner-convert.ts#joiningRunOf): the OPEN run (one
 *  per pre-joiner, the open key, 4b D10), else the most recent DONE one, with its progress. A DONE run counts as "has a checklist"
 *  (never two per person, D8): no second start, and conversion re-owns it rather than starting another (final review SHOULD-FIX 1).
 *  One read of the runs, one of the chosen runs' tasks. */
async function loadChecklists(db: Prisma.TransactionClient, ids: readonly string[], today: string): Promise<Map<string, { runId: string; progress: HrChecklistProgress }>> {
  const runs = await db.hrChecklistRun.findMany({
    where: { preJoinerId: { in: [...ids] }, status: { in: ["OPEN", "DONE"] }, kind: "ONBOARDING" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, preJoinerId: true, status: true }
  });
  if (runs.length === 0) return new Map();
  const chosen = new Map<string, string>();
  // OPEN first, then the newest DONE: the same choice as joiningRunOf.
  for (const run of [...runs.filter((r) => r.status === "OPEN"), ...runs.filter((r) => r.status !== "OPEN")]) {
    if (run.preJoinerId !== null && !chosen.has(lower(run.preJoinerId))) chosen.set(lower(run.preJoinerId), run.id);
  }
  const runIds = [...chosen.values()];
  const tasks = await db.hrChecklistTask.findMany({ where: { runId: { in: runIds } }, select: { runId: true, status: true, dueDate: true } });
  const byRun = new Map<string, { status: SharedHrChecklistTaskStatus; dueDate: string }[]>();
  for (const t of tasks) byRun.set(lower(t.runId), [...(byRun.get(lower(t.runId)) ?? []), { status: t.status as SharedHrChecklistTaskStatus, dueDate: dayKey(t.dueDate) }]);
  return new Map([...chosen].map(([preJoiner, runId]) => [preJoiner, { runId, progress: hrChecklistProgress(byRun.get(lower(runId)) ?? [], today) }]));
}

/** PENDING, on-file documents of each pre-joiner that this viewer may see (hrDocumentListWhere: MEDICAL dropped without the key). */
async function loadToCheck(db: Prisma.TransactionClient, actor: HrActor, ids: readonly string[]): Promise<Map<string, number>> {
  const healthTypeIds = await healthHrDocumentTypeIds(db);
  const grouped = await db.hrDocument.groupBy({
    by: ["preJoinerId"],
    where: { AND: [hrDocumentListWhere(actor, healthTypeIds), { preJoinerId: { in: [...ids] }, status: "PENDING", deletedAt: null, purgedAt: null, isCurrent: { not: false } }] },
    _count: { _all: true }
  });
  return new Map(grouped.flatMap((g) => (g.preJoinerId === null ? [] : [[lower(g.preJoinerId), g._count._all] as const])));
}

async function loadLookups(db: Prisma.TransactionClient, actor: HrActor, rows: readonly HrPreJoinerRow[], today: string): Promise<Lookups> {
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return { managers: new Map(), sites: new Map(), checklists: new Map(), toCheck: new Map() };
  const [managers, sites, checklists, toCheck] = await Promise.all([
    loadManagers(db, rows),
    loadSites(db, rows),
    loadChecklists(db, ids, today),
    loadToCheck(db, actor, ids)
  ]);
  return { managers, sites, checklists, toCheck };
}

function summaryOf(row: HrPreJoinerRow, lookups: Lookups, today: string): HrPreJoinerSummary {
  const plannedJoinDate = dayKey(row.plannedJoinDate);
  return {
    id: row.id,
    name: row.name,
    status: row.status as SharedHrPreJoinerStatus,
    plannedJoinDate,
    ...hrPreJoinerJoinState(plannedJoinDate, today),
    designation: row.designation,
    department: row.department,
    employmentType: row.employmentType as EmploymentTypeKey | null,
    manager: row.managerId === null ? null : (lookups.managers.get(lower(row.managerId)) ?? null),
    site: row.siteId === null ? null : (lookups.sites.get(lower(row.siteId)) ?? null),
    checklist: lookups.checklists.get(lower(row.id)) ?? null,
    documentsToCheck: lookups.toCheck.get(lower(row.id)) ?? 0,
    userId: row.userId
  };
}

/* ------------------------------------------------------------------ *
 * The detail view
 * ------------------------------------------------------------------ */

/** What a write already knows, so the view does not ask again inside the write's transaction. */
export interface HrPreJoinerViewContext {
  /** The module status (the write's assertHrmsModuleEnabled answer); read when absent. */
  hrms?: HrmsStatus;
  /**
   * The plan's seats. A write inside its transaction MUST pass them: read BEFORE the transaction (seatHeadroom calls the control
   * plane, which is never called while a row is locked), or null to show no seats and read nothing. Only a read outside any
   * transaction leaves it absent, and the view then reads them itself when the pre-joiner is ACCEPTED.
   */
  seats?: SeatHeadroom | null;
  /** The server zone's day (D16); today's when absent. */
  today?: string;
}

/** D3/D4: hr:manage AND hr:view, onboarding on, and the transition is "ok" (startChecklist: and no OPEN or DONE run; convert: ACCEPTED;
 *  uploadDocuments: and documents on). */
function powersOf(actor: HrActor, status: SharedHrPreJoinerStatus, enabled: HrmsStatus["enabled"], hasChecklist: boolean): HrPreJoinerView["can"] {
  const onboarding = holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW) && enabled.onboarding;
  const ok = (action: HrPreJoinerAction) => onboarding && hrPreJoinerTransition(status, action) === "ok";
  return {
    edit: ok("edit"),
    accept: ok("accept"),
    withdraw: ok("withdraw"),
    convert: onboarding && status === "ACCEPTED",
    startChecklist: ok("start") && !hasChecklist,
    uploadDocuments: ok("upload") && enabled.documents
  };
}

/** D5: the headroom with the count of ACCEPTED pre-joiners, read through `db`. */
async function headroomWith(db: Prisma.TransactionClient, seats: SeatHeadroom): Promise<HrSeatHeadroomView> {
  const acceptedWaiting = await db.hrPreJoiner.count({ where: { status: "ACCEPTED" } });
  return hrSeatHeadroomView(seats, acceptedWaiting);
}

/**
 * The detail view, read through `db` (a write's own transaction, or the client). The ONLY reader of the personal email and phone
 * (D2). 404 HR_PRE_JOINER_NOT_FOUND for an unknown id. No permission check here: the callers gate (hr:view to read, the write
 * keys to write). Exported for the write service and Task 6's in-transaction result.
 */
export async function hrPreJoinerViewOf(db: Prisma.TransactionClient, actor: HrActor, preJoinerId: string, context: HrPreJoinerViewContext = {}): Promise<HrPreJoinerView> {
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  const row = await db.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { ...HR_PRE_JOINER_SELECT, personalEmail: true, phone: true } });
  if (!row) throw hrPreJoinerNotFound();
  const today = context.today ?? hrChecklistToday();
  const lookups = await loadLookups(db, actor, [row], today);
  const summary = summaryOf(row, lookups, today);
  const enabled = (context.hrms ?? (await getHrmsStatus())).enabled;
  const seats = summary.status === "ACCEPTED" && context.seats !== null ? await headroomWith(db, context.seats ?? (await seatHeadroom())) : null;
  return {
    ...summary,
    personalEmail: row.personalEmail,
    phone: row.phone,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    joinedAt: row.joinedAt?.toISOString() ?? null,
    withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
    withdrawReason: row.withdrawReason as SharedHrPreJoinerWithdrawReason | null,
    retainUntil: hrPreJoinerRetainUntil(summary.status, row.withdrawnAt, serverTimezone),
    seats,
    can: powersOf(actor, summary.status, enabled, summary.checklist !== null)
  };
}

/* ------------------------------------------------------------------ *
 * HR reads (hr:view; no module gate: 4a D12)
 * ------------------------------------------------------------------ */

function assertReadsPreJoiners(actor: HrActor): void {
  if (!holds(actor, permissions.HR_VIEW)) throw readForbidden();
}

/** Each tab's statuses, its sort column and direction (D18): Upcoming by planned date, the others newest first. */
const TABS: Record<HrPreJoinerListStatus, { statuses: SharedHrPreJoinerStatus[]; field: "plannedJoinDate" | "joinedAt" | "withdrawnAt"; dir: "asc" | "desc" }> = {
  upcoming: { statuses: [...OPEN_STATUSES], field: "plannedJoinDate", dir: "asc" },
  joined: { statuses: ["JOINED"], field: "joinedAt", dir: "desc" },
  withdrawn: { statuses: ["WITHDRAWN"], field: "withdrawnAt", dir: "desc" }
};

/** The rows after the cursor row `at`, in the tab's order (the field, then id; MySQL sorts NULL first ascending, last descending). */
function afterCursor(tab: (typeof TABS)[HrPreJoinerListStatus], at: { id: string; value: Date | null }): Prisma.HrPreJoinerWhereInput {
  const { field, dir } = tab;
  const beyond = dir === "asc" ? "gt" : "lt";
  if (at.value === null) {
    // Only joinedAt / withdrawnAt can be null (a row from before its timestamp was kept): those sort last, by id.
    return { [field]: null, id: { [beyond]: at.id } };
  }
  return { OR: [{ [field]: { [beyond]: at.value } }, { [field]: at.value, id: { [beyond]: at.id } }, ...(dir === "desc" ? [{ [field]: null }] : [])] };
}

/** hr:view. hrPreJoinerListQuerySchema: upcoming (OFFERED+ACCEPTED, plannedJoinDate asc, id) is the default; joined and withdrawn
 *  are newest first. take 1-50 (25); a cursor naming no row in the list -> 422 HR_CURSOR_INVALID. No module gate. */
export async function listHrPreJoiners(actor: HrActor, query: unknown): Promise<HrPreJoinersPage> {
  assertReadsPreJoiners(actor);
  const q = hrPreJoinerListQuerySchema.parse(query ?? {});
  const tab = TABS[q.status ?? "upcoming"];
  const limit = q.take ?? TAKE_DEFAULT;
  const where: Prisma.HrPreJoinerWhereInput = { status: { in: tab.statuses } };
  const filters: Prisma.HrPreJoinerWhereInput[] = [where];
  if (q.cursor !== undefined) {
    const at = await prisma.hrPreJoiner.findFirst({ where: { AND: [where, { id: q.cursor }] }, select: { id: true, [tab.field]: true } });
    if (!at) throw cursorInvalid();
    filters.push(afterCursor(tab, { id: at.id, value: (at as Record<string, unknown>)[tab.field] as Date | null }));
  }
  const rows = await prisma.hrPreJoiner.findMany({
    where: { AND: filters },
    orderBy: [{ [tab.field]: tab.dir }, { id: tab.dir }],
    take: limit + 1,
    select: HR_PRE_JOINER_SELECT
  });
  const page = rows.slice(0, limit);
  const today = hrChecklistToday();
  const lookups = await loadLookups(prisma, actor, page, today);
  return { items: page.map((row) => summaryOf(row, lookups, today)), nextCursor: rows.length > limit ? page[page.length - 1].id : null };
}

/** hr:view; unknown -> 404 HR_PRE_JOINER_NOT_FOUND. The only reader of personalEmail and phone (D2). can.* from D3/D4 and the modules. */
export async function getHrPreJoiner(actor: HrActor, preJoinerId: string): Promise<HrPreJoinerView> {
  assertReadsPreJoiners(actor);
  if (!validId(preJoinerId)) throw hrPreJoinerNotFound();
  return hrPreJoinerViewOf(prisma, actor, preJoinerId, { hrms: await getHrmsStatus() });
}

/** hr:view. D5: the plan's seats and the ACCEPTED pre-joiners waiting for one. Advisory: nothing is reserved. */
export async function getHrSeatHeadroom(actor: HrActor): Promise<HrSeatHeadroomView> {
  assertReadsPreJoiners(actor);
  return headroomWith(prisma, await seatHeadroom());
}
