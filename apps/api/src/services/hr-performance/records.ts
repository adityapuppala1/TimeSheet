/**
 * Reading entries: one loader with everything the rules need and no text or rating in it, and one with the texts of a single
 * entry. Lists, counts, reminders and exports are built from the first.
 */
import type { Prisma } from "@prisma/client";
import type { HrOrgPerson, HrPerfCompetency, HrPerfCycleInput, HrPerfEntryState, HrPerfGoal, HrPerfPhases, HrPerfScale, HrPerfSheetStatus } from "@timesheet/shared";
import { isHrChecklistActiveHuman } from "../hr-checklists/checklist-rules.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { assertModule, hasModule } from "../module-access.service.js";
import { mayConfigure, mayView, perfCycleNotFound, type HrPerfActor, type Tx } from "./core.js";
import { competenciesOf, isPublished, type PerfFacts } from "./rules.js";
import { perfVisible, type PerfRelation, type PerfStage, type PerfVisible } from "./visibility.js";

export const perfToday = hrChecklistToday;

const CYCLE = { id: true, name: true, status: true, version: true, periodStart: true, periodEnd: true, publishOn: true, config: true, scale: true, competencies: true, openedAt: true, closedAt: true } as const satisfies Prisma.HrPerfCycleSelect;
type CycleRow = Prisma.HrPerfCycleGetPayload<{ select: typeof CYCLE }>;

export interface PerfCycleRecord extends Omit<CycleRow, "config" | "scale" | "competencies"> {
  config: HrPerfCycleInput;
  scale: HrPerfScale | null;
  competencies: HrPerfCompetency[];
}

const cycleOf = (row: CycleRow): PerfCycleRecord => {
  const config = row.config as unknown as HrPerfCycleInput;
  return { ...row, config, scale: row.scale as unknown as HrPerfScale | null, competencies: (row.competencies ?? []) as unknown as HrPerfCompetency[] };
};

export async function loadCycle(db: Tx, id: string): Promise<PerfCycleRecord> {
  const row = await db.hrPerfCycle.findUnique({ where: { id }, select: CYCLE });
  if (!row) throw perfCycleNotFound();
  return cycleOf(row);
}

/** Several at once, the newest first. */
export const loadCycles = async (db: Tx, where: Prisma.HrPerfCycleWhereInput): Promise<PerfCycleRecord[]> => (await db.hrPerfCycle.findMany({ where, orderBy: [{ periodStart: "desc" }, { createdAt: "desc" }, { id: "asc" }], select: CYCLE })).map(cycleOf);

const ENTRY = {
  id: true,
  cycleId: true,
  userId: true,
  reviewerId: true,
  reviewerNamed: true,
  state: true,
  version: true,
  departmentName: true,
  gradeId: true,
  goalsLeftOut: true,
  lockedAt: true,
  publishedAt: true,
  acknowledgedAt: true,
  managerToldId: true,
  erasedAt: true
} as const satisfies Prisma.HrPerfEntrySelect;
export type PerfEntryRow = Prisma.HrPerfEntryGetPayload<{ select: typeof ENTRY }>;

interface Draftable {
  status: "DRAFT" | "SUBMITTED";
  /** Somebody saved something. */
  begun: boolean;
}
export interface PerfRecord {
  entry: PerfEntryRow;
  cycle: PerfCycleRecord;
  person: HrOrgPerson;
  designation: string | null;
  reviewer: HrOrgPerson;
  managerId: string | null;
  sheetSent: boolean;
  self: Draftable;
  review: Draftable;
  facts: PerfFacts;
}

const LOST: HrOrgPerson = { id: "", name: "Former user", avatarUrl: null, active: false };

async function accountsOf(db: Tx, ids: readonly string[]) {
  const rows = await db.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true, avatarUrl: true, status: true, deletedAt: true, isAgent: true, managerId: true, designation: true } });
  return new Map(rows.map((r) => [r.id, { person: { id: r.id, name: r.name, avatarUrl: r.avatarUrl, active: isHrChecklistActiveHuman(r) }, managerId: r.managerId, designation: r.designation }]));
}

/** The entries `where` selects, in no particular order. `cycles`: when the caller has read them already. */
export async function loadRecords(db: Tx, where: Prisma.HrPerfEntryWhereInput, cycles?: readonly PerfCycleRecord[]): Promise<PerfRecord[]> {
  const entries = await db.hrPerfEntry.findMany({ where, select: ENTRY });
  if (entries.length === 0) return [];
  const byCycle = cycles ?? (await db.hrPerfCycle.findMany({ where: { id: { in: [...new Set(entries.map((e) => e.cycleId))] } }, select: CYCLE })).map(cycleOf);
  const entryId = { in: entries.map((e) => e.id) };
  const [sheets, reviews, waiting, accounts] = await Promise.all([
    db.hrPerfSheet.findMany({ where: { entryId }, select: { entryId: true, status: true, submittedAt: true } }),
    db.hrPerfReview.findMany({ where: { entryId }, select: { entryId: true, kind: true, status: true, savedAt: true } }),
    db.hrPerfGoalChange.findMany({ where: { entryId, status: "PENDING" }, select: { entryId: true } }),
    accountsOf(db, entries.flatMap((e) => [e.userId, e.reviewerId]))
  ]);
  const cycleById = new Map(byCycle.map((c) => [c.id, c]));
  const sheetOf = new Map(sheets.map((s) => [s.entryId, s]));
  const reviewOf = new Map(reviews.map((r) => [`${r.kind}:${r.entryId}`, r]));
  const changing = new Set(waiting.map((w) => w.entryId));
  const today = perfToday();
  const draftable = (kind: "SELF" | "MANAGER", id: string): Draftable => {
    const row = reviewOf.get(`${kind}:${id}`);
    return { status: row?.status === "SUBMITTED" ? "SUBMITTED" : "DRAFT", begun: (row?.savedAt ?? null) !== null };
  };
  return entries.flatMap((entry) => {
    const cycle = cycleById.get(entry.cycleId);
    if (!cycle) return [];
    const account = accounts.get(entry.userId);
    const person = account?.person ?? { ...LOST, id: entry.userId };
    const sheet = sheetOf.get(entry.id);
    const [self, review] = [draftable("SELF", entry.id), draftable("MANAGER", entry.id)];
    return [
      {
        entry,
        cycle,
        person,
        designation: account?.designation ?? null,
        managerId: account?.managerId ?? null,
        reviewer: accounts.get(entry.reviewerId)?.person ?? { ...LOST, id: entry.reviewerId },
        sheetSent: (sheet?.submittedAt ?? null) !== null,
        self,
        review,
        facts: {
          today,
          cycleStatus: cycle.status,
          phases: cycle.config.phases,
          state: entry.state as HrPerfEntryState,
          personActive: person.active,
          erased: entry.erasedAt !== null,
          goalsLeftOut: entry.goalsLeftOut,
          locked: entry.lockedAt !== null,
          sheet: (sheet?.status ?? "DRAFT") as HrPerfSheetStatus,
          selfDone: self.status === "SUBMITTED",
          reviewDone: review.status === "SUBMITTED",
          changeWaiting: changing.has(entry.id)
        }
      }
    ];
  });
}

export async function loadRecord(db: Tx, entryId: string): Promise<PerfRecord | null> {
  return (await loadRecords(db, { id: entryId }))[0] ?? null;
}

/**
 * Who the caller is to this entry. Every reading and every action asks here, so "Roles & access" is decided here too: without "My goals
 * and reviews" one's own entry is closed, and without "Team reviews" the reviewer keeps only what HR rights give them. `self` is never
 * dropped quietly: whoever holds HR rights would then have them over their own entry.
 */
export function relationTo(actor: HrPerfActor, entry: { userId: string; reviewerId: string }): PerfRelation {
  const self = entry.userId === actor.id;
  if (self) assertModule(actor, "performance.mine");
  const [config, view] = [mayConfigure(actor), mayView(actor)];
  const reviewer = entry.reviewerId === actor.id;
  if (reviewer && !self && !config && !view) assertModule(actor, "performance.team");
  return { self, reviewer: reviewer && hasModule(actor, "performance.team"), config, view };
}

export function stageOf(record: PerfRecord, hrReadsPublished: boolean): PerfStage {
  const { facts, cycle } = record;
  return {
    sheet: facts.sheet,
    sent: record.sheetSent,
    selfDone: facts.selfDone,
    reviewDone: facts.reviewDone,
    calibrated: facts.phases.CALIBRATION !== null,
    locked: facts.locked,
    published: isPublished(facts.state),
    hrReadsPublished,
    peerFeedback: facts.phases.PEER !== null,
    sharedWithPerson: cycle.config.peer?.sharedWithPerson === true
  };
}

export const visibleTo = (actor: HrPerfActor, record: PerfRecord, hrReadsPublished: boolean): PerfVisible | null => perfVisible(relationTo(actor, record.entry), stageOf(record, hrReadsPublished));

export const recordCompetencies = (record: PerfRecord) => competenciesOf(record.cycle.config, record.cycle.competencies, record.entry.gradeId);
export const phasesOf = (record: PerfRecord): HrPerfPhases => record.cycle.config.phases;
export const goalsOf = (stored: unknown): HrPerfGoal[] => (Array.isArray(stored) ? (stored as HrPerfGoal[]) : []);
