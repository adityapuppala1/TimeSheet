/** Lists and counts of entries (programme phase 6): never a rating, a score or a text. */
import {
  HR_PERF_PAGE_SIZE,
  hrPerfEntryFilters,
  type HrPerfCycleView,
  type HrPerfEntryFilter,
  type HrPerfEntryList,
  type HrPerfEntryRow,
  type HrPerfStepProgress
} from "@timesheet/shared";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { loadHrConfigRecipients } from "../hr-recipients.js";
import { mayConfigure, mayView, perfForbidden, perfInvalid, type HrPerfActor, type Tx } from "./core.js";
import { loadCycle, loadRecords, type PerfCycleRecord, type PerfRecord } from "./records.js";
import { hasGoals, isMissing, isOpen, isOver, isPublished, isReady, overdueSteps } from "./rules.js";

/** With one HR Admin nobody could calibrate that person (D4): their manager's rating stands, and publishing does not wait. */
export async function soleConfigId(): Promise<string | null> {
  const holders = await loadHrConfigRecipients();
  return holders.length === 1 ? holders[0].id : null;
}

const draftState = (d: PerfRecord["self"]): "NONE" | "DRAFT" | "SUBMITTED" => {
  if (d.status === "SUBMITTED") return "SUBMITTED";
  return d.begun ? "DRAFT" : "NONE";
};

/** Still to be looked at by HR (D3, D16): for somebody who is active and not finished. */
const inWork = (r: PerfRecord) => r.facts.state === "ACTIVE" && r.facts.cycleStatus === "OPEN" && r.person.active;
export const reviewerLeft = (r: PerfRecord) => inWork(r) && !r.reviewer.active;
export const managerDiffers = (r: PerfRecord, activeManagers: ReadonlySet<string>) =>
  inWork(r) && !r.entry.reviewerNamed && r.managerId !== null && r.managerId !== r.entry.reviewerId && r.managerId !== r.entry.userId && activeManagers.has(r.managerId);

export async function activeManagersOf(db: Tx, records: readonly PerfRecord[]): Promise<Set<string>> {
  const people = await loadHrOrgPeople(db, records.map((r) => r.managerId));
  return new Set([...people.values()].filter((p) => p.active).map((p) => p.id));
}

const NO_ROW_ACTION: HrPerfEntryRow["can"] = { handOver: false };
/** What the lists and the write agree on: hand-over by hr:config, never on one's own. */
export const perfRowCan = (actor: HrPerfActor, r: Pick<PerfRecord, "entry" | "facts">): HrPerfEntryRow["can"] => ({ handOver: mayConfigure(actor) && r.entry.userId !== actor.id && isOpen(r.facts) });

/** One line. On the caller's own entry the manager review is not mentioned (D4: only the person's view). */
function rowOf(r: PerfRecord, actorId: string): HrPerfEntryRow {
  const own = r.entry.userId === actorId;
  const late = overdueSteps(r.facts);
  return {
    id: r.entry.id,
    version: own ? 0 : r.entry.version,
    person: r.person,
    designation: r.designation,
    department: r.entry.departmentName,
    reviewer: r.reviewer,
    cycle: { id: r.cycle.id, name: r.cycle.name },
    state: r.facts.state,
    goals: hasGoals(r.facts) ? r.facts.sheet : null,
    goalChangeWaiting: r.facts.changeWaiting,
    self: r.facts.phases.SELF === null ? null : draftState(r.self),
    review: own ? "NONE" : draftState(r.review),
    overdue: own ? late.filter((s) => s !== "REVIEW") : late,
    managerNow: null,
    can: NO_ROW_ACTION
  };
}

interface Judged {
  row: HrPerfEntryRow;
  record: PerfRecord;
  attention: boolean;
  own: boolean;
  ready: boolean;
}

const FILTERS: Record<HrPerfEntryFilter, (j: Judged) => boolean> = {
  ALL: () => true,
  OVERDUE: (j) => j.row.overdue.length > 0,
  ATTENTION: (j) => j.attention,
  GOALS_WAITING: (j) => j.record.facts.state === "ACTIVE" && j.record.facts.cycleStatus === "OPEN" && (j.row.goals === "SUBMITTED" || j.row.goalChangeWaiting),
  REVIEW_WAITING: (j) => !j.own && j.record.facts.state === "ACTIVE" && j.record.facts.cycleStatus === "OPEN" && !j.record.facts.reviewDone,
  READY: (j) => !j.own && j.ready,
  PUBLISHED: (j) => isPublished(j.record.facts.state),
  LEFT_OUT: (j) => j.record.facts.state === "LEFT_OUT"
};

export function readFilter(value: unknown): HrPerfEntryFilter {
  if (value === undefined || value === "") return "ALL";
  const found = hrPerfEntryFilters.find((f) => f === value);
  if (!found) throw perfInvalid("Choose another filter.");
  return found;
}
export function readPage(value: unknown): number {
  if (value === undefined || value === "") return 1;
  const page = typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : 0;
  if (page < 1) throw perfInvalid("Choose another page.");
  return page;
}
export function readText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 100) throw perfInvalid("Search for a shorter text.");
  return value.trim();
}

async function listOf(actor: HrPerfActor, records: PerfRecord[], query: { filter?: unknown; q?: unknown; page?: unknown }, forHr: boolean): Promise<HrPerfEntryList> {
  const [filter, page, q] = [readFilter(query.filter), readPage(query.page), readText(query.q).toLocaleLowerCase("en")];
  const managers = forHr ? await activeManagersOf(prisma, records) : new Set<string>();
  const people = await loadHrOrgPeople(prisma, forHr ? records.map((r) => r.managerId) : []);
  const sole = await soleConfigId();
  const judged = records.map((record): Judged => {
    const own = record.entry.userId === actor.id;
    const moved = forHr && managerDiffers(record, managers);
    const row = { ...rowOf(record, actor.id), managerNow: moved && mayConfigure(actor) ? hrOrgPersonOf(people, record.managerId) : null, can: forHr ? perfRowCan(actor, record) : NO_ROW_ACTION };
    return { record, own, row, attention: reviewerLeft(record) || moved, ready: isReady(record.facts, record.entry.userId === sole) };
  });
  const found = judged.filter((j) => FILTERS[filter](j) && (q === "" || j.row.person.name.toLocaleLowerCase("en").includes(q)));
  found.sort((a, b) => b.record.cycle.periodStart.localeCompare(a.record.cycle.periodStart) || a.row.person.name.localeCompare(b.row.person.name) || a.row.id.localeCompare(b.row.id));
  return { items: found.slice((page - 1) * HR_PERF_PAGE_SIZE, page * HR_PERF_PAGE_SIZE).map((j) => j.row), total: found.length, page };
}

/** The entries the caller reviews. Never their own. */
export async function getPerfTeam(actor: HrPerfActor, query: { cycleId?: unknown; filter?: unknown; q?: unknown; page?: unknown }): Promise<HrPerfEntryList> {
  const cycleId = readText(query.cycleId);
  return listOf(actor, await loadRecords(prisma, { reviewerId: actor.id, userId: { not: actor.id }, ...(cycleId ? { cycleId } : {}) }), query, false);
}

/** hr:view. */
export async function getPerfCycleEntries(actor: HrPerfActor, cycleId: string, query: { filter?: unknown; q?: unknown; page?: unknown }): Promise<HrPerfEntryList> {
  if (!mayView(actor)) throw perfForbidden();
  const cycle = await loadCycle(prisma, cycleId);
  return listOf(actor, await loadRecords(prisma, { cycleId: cycle.id }, [cycle]), query, true);
}

/* ---------- Counts of one cycle ---------- */

export const countPublished = (records: readonly PerfRecord[]) => records.filter((r) => isPublished(r.facts.state)).length;
export const included = (records: readonly PerfRecord[]) => records.filter((r) => r.facts.state !== "LEFT_OUT");
/** Counted by the steps: somebody left out or gone is not, unless they had finished. */
const counted = (r: PerfRecord) => r.facts.state !== "LEFT_OUT" && (r.person.active || isPublished(r.facts.state));

/** Peer answers across the whole cycle. Never for an anonymous round (D13): "all" or "none" would say who answered, and a growing number when. */
/** Whether the caller can remind is added by getPerfCycle. */
type StepCount = Omit<HrPerfStepProgress, "canRemind">;
export function peerProgress(cycle: PerfCycleRecord, today: string, requests: ReadonlyArray<{ entryId: string; status: string }>): StepCount {
  const over = isOver(cycle.config.phases.PEER, today);
  const done = cycle.config.peer?.anonymous === false ? requests.filter((r) => r.status === "SUBMITTED").length : null;
  const open = requests.filter((r) => r.status === "OPEN").length;
  return { step: "PEER", done, total: requests.length, overdue: over && cycle.status === "OPEN" && cycle.config.peer?.anonymous === false ? open : 0 };
}

export async function perfProgress(cycle: PerfCycleRecord, records: readonly PerfRecord[], today: string): Promise<StepCount[]> {
  const { phases } = cycle.config;
  const all = records.filter(counted);
  const step = (name: "GOALS" | "SELF" | "REVIEW", done: (r: PerfRecord) => boolean): StepCount => ({
    step: name,
    done: all.filter(done).length,
    total: all.length,
    overdue: all.filter((r) => overdueSteps(r.facts).includes(name)).length
  });
  const requests = phases.PEER === null ? [] : await prisma.hrPerfPeerRequest.findMany({ where: { cycleId: cycle.id }, select: { entryId: true, status: true } });
  return [
    ...(phases.GOALS ? [step("GOALS", (r) => r.facts.goalsLeftOut || r.facts.sheet === "APPROVED")] : []),
    ...(phases.SELF ? [step("SELF", (r) => r.facts.selfDone)] : []),
    ...(phases.PEER ? [peerProgress(cycle, today, requests)] : []),
    step("REVIEW", (r) => r.facts.reviewDone)
  ];
}

/** The REVIEW step of perfProgress for several cycles in one read: the same people (`counted`), done and total. A cycle without entries is not in it. */
export async function managerReviewCounts(cycleIds: readonly string[]): Promise<Map<string, { done: number; total: number }>> {
  if (cycleIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ cycleId: string; total: unknown; done: unknown }>>`
    SELECT e.cycleId, SUM(e.counted) AS total, SUM(e.counted AND r.id IS NOT NULL) AS done
    FROM (
      SELECT x.id, x.cycleId, (x.state <> 'LEFT_OUT' AND (x.state IN ('PUBLISHED', 'ACKNOWLEDGED') OR COALESCE(u.status = 'ACTIVE' AND u.deletedAt IS NULL AND u.isAgent = 0, 0))) AS counted
      FROM \`HrPerfEntry\` x LEFT JOIN \`User\` u ON u.id = x.userId WHERE x.cycleId IN (${Prisma.join([...cycleIds])})
    ) e
    LEFT JOIN \`HrPerfReview\` r ON r.entryId = e.id AND r.kind = 'MANAGER' AND r.status = 'SUBMITTED'
    GROUP BY e.cycleId`;
  return new Map(rows.map((r) => [r.cycleId, { done: Number(r.done), total: Number(r.total) }]));
}

export function publishCounts(records: readonly PerfRecord[], sole: string | null): HrPerfCycleView["publish"] {
  const mine = (r: PerfRecord) => r.entry.userId === sole;
  return { ready: records.filter((r) => isReady(r.facts, mine(r))).length, missing: records.filter((r) => isMissing(r.facts, mine(r))).length };
}
export function calibrationCounts(cycle: PerfCycleRecord, records: readonly PerfRecord[]): HrPerfCycleView["calibration"] {
  if (cycle.config.phases.CALIBRATION === null) return null;
  const submitted = included(records).filter((r) => r.facts.reviewDone);
  return { locked: submitted.filter((r) => r.facts.locked).length, waiting: submitted.filter((r) => !r.facts.locked && r.facts.state === "ACTIVE" && !r.facts.erased).length };
}
