/** Calibration (programme phase 6 D14), the spread of ratings and the two CSV files (D18). hr:config; hr:view gets what D18 says. */
import type { Prisma } from "@prisma/client";
import {
  HR_PERF_ENTRY_STATE_LABELS,
  HR_PERF_SHEET_STATUS_LABELS,
  HR_PERF_SHORT_COMMENT,
  HR_PERF_STEP_LABELS,
  hrPerfCountsSchema,
  hrPerfExportKinds,
  hrPerfFinalRatingSchema,
  hrPerfReasonSchema,
  hrPerfSpread,
  type HrPerfCalibrationRow,
  type HrPerfCalibrationView,
  type HrPerfDiscussFlag,
  type HrPerfExportKind,
  type HrPerfReviewContent,
  type HrPerfScale,
  type HrPerfScore,
  type HrPerfSpread,
  type HrPerfSpreadGroup
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { CSV_EOL, csvCell, UTF8_BOM } from "../../utils/csv.js";
import { audit } from "../audit.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { lockCycle, mayConfigure, mayView, perfChanged, perfForbidden, perfInvalid, perfState, perfTransaction, type HrPerfActor, type Tx } from "./core.js";
import { actOnEntry, assertPerfMay, auditCycle, auditEntry, findEntry } from "./entry-access.js";
import { loadCycle, loadRecords, relationTo, type PerfCycleRecord, type PerfRecord } from "./records.js";
import { isPublished, overdueSteps } from "./rules.js";

const levelsOf = (cycle: PerfCycleRecord): HrPerfScale => cycle.scale ?? { id: "", name: "", archived: false, levels: [], guide: null };

interface Rated {
  record: PerfRecord;
  finalRating: number;
  score: HrPerfScore;
  content: HrPerfReviewContent;
  selfScore: number | null;
  hasCheckIns: boolean;
}

/** Submitted reviews with their ratings. Only for hr:config, and always without the caller's own (D4) unless it is published. */
async function loadRated(db: Tx, records: readonly PerfRecord[]): Promise<Rated[]> {
  const done = records.filter((r) => r.facts.reviewDone && r.facts.state !== "LEFT_OUT");
  const entryId = { in: done.map((r) => r.entry.id) };
  const [entries, reviews, checkIns] = await Promise.all([
    db.hrPerfEntry.findMany({ where: { id: entryId }, select: { id: true, finalRating: true } }),
    db.hrPerfReview.findMany({ where: { entryId, status: "SUBMITTED" }, select: { entryId: true, kind: true, score: true, content: true } }),
    db.hrPerfCheckIn.findMany({ where: { entryId }, select: { entryId: true }, distinct: ["entryId"] })
  ]);
  const finalOf = new Map(entries.map((e) => [e.id, e.finalRating]));
  const reviewOf = new Map(reviews.map((r) => [`${r.kind}:${r.entryId}`, r]));
  const checked = new Set(checkIns.map((c) => c.entryId));
  return done.flatMap((record) => {
    const review = reviewOf.get(`MANAGER:${record.entry.id}`);
    const finalRating = finalOf.get(record.entry.id) ?? null;
    // Erased (D22): there is no rating left to show.
    if (!review?.score || !review.content || finalRating === null) return [];
    const self = reviewOf.get(`SELF:${record.entry.id}`)?.score as unknown as HrPerfScore | null | undefined;
    return [{ record, finalRating, score: review.score as unknown as HrPerfScore, content: review.content as unknown as HrPerfReviewContent, selfScore: self?.overall ?? null, hasCheckIns: checked.has(record.entry.id) }];
  });
}

/** Rules, not AI: things to talk about, never a proposed rating. */
export function discussFlags(rated: Pick<Rated, "score" | "content" | "selfScore" | "hasCheckIns">, levels: number, withGoals: boolean): HrPerfDiscussFlag[] {
  const { overall } = rated.score;
  const flags: HrPerfDiscussFlag[] = [];
  if (overall !== null && rated.selfScore !== null && Math.abs(Math.round(overall * 100) - Math.round(rated.selfScore * 100)) > 100) flags.push("SELF_DIFFERS");
  if (rated.content.goals.some((g) => (g.rating === 1 || g.rating === levels) && g.comment.trim().length < HR_PERF_SHORT_COMMENT)) flags.push("SHORT_COMMENT");
  if (withGoals && !rated.hasCheckIns) flags.push("NO_CHECK_INS");
  return flags;
}

function assertCalibrated(cycle: PerfCycleRecord): void {
  if (cycle.config.phases.CALIBRATION === null || cycle.status === "DRAFT") throw perfState("There is no calibration in this cycle.");
}

const othersOf = (records: readonly PerfRecord[], actor: HrPerfActor) => records.filter((r) => r.entry.userId !== actor.id);
const waitingOf = (records: readonly PerfRecord[]) => records.filter((r) => r.facts.state === "ACTIVE" && r.person.active && !r.facts.reviewDone).length;

export async function getPerfCalibration(actor: HrPerfActor, cycleId: string): Promise<HrPerfCalibrationView> {
  if (!mayConfigure(actor)) throw perfForbidden();
  const cycle = await loadCycle(prisma, cycleId);
  assertCalibrated(cycle);
  const all = await loadRecords(prisma, { cycleId: cycle.id }, [cycle]);
  const others = othersOf(all, actor);
  const rated = await loadRated(prisma, others);
  const scale = levelsOf(cycle);
  const levels = scale.levels.length;
  const rows = rated
    .map(({ record: r, ...rest }): HrPerfCalibrationRow => ({
      entryId: r.entry.id,
      person: r.person,
      designation: r.designation,
      reviewer: r.reviewer,
      selfScore: rest.selfScore,
      score: rest.score.overall ?? 0,
      managerRating: rest.score.rating ?? 0,
      finalRating: rest.finalRating,
      locked: r.facts.locked,
      flags: discussFlags(rest, levels, rest.content.goals.length > 0)
    }))
    .sort((a, b) => (a.reviewer?.name ?? "").localeCompare(b.reviewer?.name ?? "") || a.person.name.localeCompare(b.person.name));
  const counts = (some: readonly HrPerfCalibrationRow[]) => scale.levels.map((_, i) => some.filter((r) => r.finalRating === i + 1).length);
  const reviewers = [...new Map(rows.map((r) => [r.reviewer?.id, r.reviewer])).values()];
  const open = cycle.status === "OPEN";
  const unlocked = rows.some((r) => !r.locked);
  return {
    cycle: { id: cycle.id, name: cycle.name, version: cycle.version },
    scale,
    rows,
    grid: reviewers.map((reviewer) => ({ reviewer, counts: counts(rows.filter((r) => r.reviewer?.id === reviewer?.id)) })),
    total: counts(rows),
    waiting: waitingOf(others),
    callerIsIn: all.some((r) => r.entry.userId === actor.id && r.facts.state !== "LEFT_OUT"),
    can: { change: open && unlocked, finish: open && unlocked, reopen: open && others.some((r) => r.facts.locked && r.facts.state === "ACTIVE" && !r.facts.erased) }
  };
}

/** Race 3: the entry's lock comes with the cycle in share mode, so finishing and publishing wait, or win and refuse this. */
export async function changePerfFinalRating(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfCalibrationView> {
  const { from, to, reason } = hrPerfFinalRatingSchema.parse(body);
  assertPerfMay(relationTo(actor, await findEntry(entryId)), "HR");
  const cycleId = await actOnEntry(actor, entryId, "HR", async (tx, r) => {
    assertCalibrated(r.cycle);
    if (r.facts.cycleStatus !== "OPEN" || r.facts.state !== "ACTIVE" || !r.facts.reviewDone) throw perfState("This rating cannot be changed now.");
    if (r.facts.locked) throw perfState("Calibration is finished for this person. Reopen it first.");
    if (to > levelsOf(r.cycle).levels.length) throw perfInvalid("Choose a rating of this cycle's scale.");
    const now = await tx.hrPerfEntry.findUnique({ where: { id: r.entry.id }, select: { finalRating: true } });
    if (now?.finalRating !== from) throw perfChanged();
    await tx.hrPerfEntry.update({ where: { id: r.entry.id }, data: { finalRating: to, version: { increment: 1 } }, select: { id: true } });
    await tx.hrPerfRatingChange.create({ data: { entryId: r.entry.id, byId: actor.id, fromRating: from, toRating: to, reason }, select: { id: true } });
    await auditEntry(tx, actor, "rating_changed", r);
    return r.cycle.id;
  });
  return getPerfCalibration(actor, cycleId);
}

/**
 * Locks what is submitted. The caller's own is locked with the others, unchanged and unseen: nobody could finish it otherwise in a
 * company with one HR Admin. The counts are those of the screen, where the caller is not in.
 */
export async function finishPerfCalibration(actor: HrPerfActor, cycleId: string, body: unknown): Promise<HrPerfCalibrationView> {
  if (!mayConfigure(actor)) throw perfForbidden();
  const sent = hrPerfCountsSchema.parse(body);
  await perfTransaction(async (tx) => {
    await lockCycle(tx, cycleId);
    const cycle = await loadCycle(tx, cycleId);
    assertCalibrated(cycle);
    if (cycle.status !== "OPEN") throw perfState("This cycle is not open.");
    const all = await loadRecords(tx, { cycleId: cycle.id }, [cycle]);
    const others = othersOf(all, actor);
    const open = (r: PerfRecord) => r.facts.reviewDone && !r.facts.locked && r.facts.state === "ACTIVE" && !r.facts.erased;
    if (others.filter(open).length !== sent.ready || waitingOf(others) !== sent.missing) throw perfChanged();
    await tx.hrPerfEntry.updateMany({ where: { id: { in: all.filter(open).map((r) => r.entry.id) } }, data: { lockedAt: new Date(), version: { increment: 1 } } });
    await tx.hrPerfCycle.update({ where: { id: cycle.id }, data: { version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "calibration_finished", cycle.id, { ready: sent.ready, missing: sent.missing });
  });
  return getPerfCalibration(actor, cycleId);
}

/** Unlocks what is not published. The reason stays with the cycle. */
export async function reopenPerfCalibration(actor: HrPerfActor, cycleId: string, body: unknown): Promise<HrPerfCalibrationView> {
  if (!mayConfigure(actor)) throw perfForbidden();
  const { reason } = hrPerfReasonSchema.parse(body);
  await perfTransaction(async (tx) => {
    await lockCycle(tx, cycleId);
    const cycle = await loadCycle(tx, cycleId);
    assertCalibrated(cycle);
    if (cycle.status !== "OPEN") throw perfState("This cycle is not open.");
    const opened = await tx.hrPerfEntry.updateMany({ where: { cycleId: cycle.id, state: "ACTIVE", lockedAt: { not: null }, erasedAt: null }, data: { lockedAt: null, version: { increment: 1 } } });
    if (opened.count === 0) throw perfState("There is nothing to reopen.");
    const { calibrationLog } = await tx.hrPerfCycle.findUniqueOrThrow({ where: { id: cycle.id }, select: { calibrationLog: true } });
    const log = [...(Array.isArray(calibrationLog) ? calibrationLog : []), { at: new Date().toISOString(), byId: actor.id, reason }] as Prisma.InputJsonValue;
    await tx.hrPerfCycle.update({ where: { id: cycle.id }, data: { calibrationLog: log, version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "calibration_reopened", cycle.id);
  });
  return getPerfCalibration(actor, cycleId);
}

/* ---------- Spread ---------- */

/** By department. hr:config from the first review on, without their own until it is published; hr:view alone once the cycle is
 *  closed, of published results only: watching the numbers grow would name people. */
export async function getPerfSpread(actor: HrPerfActor, cycleId: string, known?: PerfCycleRecord): Promise<HrPerfSpread> {
  if (!mayView(actor)) throw perfForbidden();
  const cycle = known ?? (await loadCycle(prisma, cycleId));
  const config = mayConfigure(actor);
  if (!config && cycle.status !== "CLOSED") throw perfForbidden();
  // What loadRated counts, without a score, a text or a name: submitted manager reviews that still have a rating (D22 erases it).
  const rated = await prisma.$queryRaw<Array<{ userId: string; state: string; departmentName: string | null; finalRating: number }>>`
    SELECT e.userId, e.state, e.departmentName, e.finalRating FROM \`HrPerfEntry\` e
    JOIN \`HrPerfReview\` r ON r.entryId = e.id AND r.kind = 'MANAGER' AND r.status = 'SUBMITTED' AND JSON_TYPE(r.score) <> 'NULL' AND JSON_TYPE(r.content) <> 'NULL'
    WHERE e.cycleId = ${cycle.id} AND e.state <> 'LEFT_OUT' AND e.finalRating IS NOT NULL`;
  const seen = rated.filter((r) => isPublished(r.state) || (config && r.userId !== actor.id));
  const labels = levelsOf(cycle).levels.map((l) => l.label);
  const groups = new Map<string, HrPerfSpreadGroup>();
  for (const { departmentName, finalRating } of seen) {
    const name = departmentName ?? "No department";
    const group = groups.get(name) ?? { name, counts: labels.map(() => 0) };
    group.counts[finalRating - 1] += 1;
    groups.set(name, group);
  }
  return hrPerfSpread(labels, [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)));
}

/* ---------- CSV ---------- */

const line = (cells: readonly unknown[]) => cells.map(csvCell).join(",");
const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? "";
const DONE = { NONE: "Not started", DRAFT: "Draft", SUBMITTED: "Submitted" } as const;
const stateOf = (d: PerfRecord["self"]) => {
  if (d.status === "SUBMITTED") return DONE.SUBMITTED;
  return d.begun ? DONE.DRAFT : DONE.NONE;
};

function progressLines(records: readonly PerfRecord[], actorId: string): string[] {
  const rows = records.map((r) => {
    // The person's own line does not say how far the manager review is.
    const own = r.entry.userId === actorId;
    const goals = r.facts.phases.GOALS === null || r.facts.goalsLeftOut ? "Not part of it" : HR_PERF_SHEET_STATUS_LABELS[r.facts.sheet];
    const late = overdueSteps(r.facts).filter((s) => !own || s !== "REVIEW");
    return line([r.person.name, r.entry.departmentName, r.designation, r.reviewer.name, HR_PERF_ENTRY_STATE_LABELS[r.facts.state], goals, r.facts.phases.SELF === null ? "Not part of it" : stateOf(r.self), own ? "" : stateOf(r.review), late.map((s) => HR_PERF_STEP_LABELS[s]).join("; ")]);
  });
  return [line(["Person", "Department", "Designation", "Reviewer", "State", "Goals", "Self review", "Manager review", "Overdue"]), ...rows];
}

function ratingLines(rated: readonly Rated[], scale: HrPerfScale): string[] {
  const rows = rated.map(({ record: r, score, finalRating }) =>
    line([r.person.name, r.entry.departmentName, r.designation, r.reviewer.name, score.goals, score.competencies, score.overall, score.rating, finalRating, scale.levels[finalRating - 1]?.label, day(r.entry.publishedAt), day(r.entry.acknowledgedAt)])
  );
  return [line(["Person", "Department", "Designation", "Reviewer", "Goals score", "Competencies score", "Score", "Rating from score", "Final rating", "Final rating name", "Published on", "Read on"]), ...rows];
}

export function readExportKind(value: unknown): HrPerfExportKind {
  const kind = hrPerfExportKinds.find((k) => k === value);
  if (!kind) throw perfInvalid("Choose what to download.");
  return kind;
}

export async function exportPerfCycle(actor: HrPerfActor, cycleId: string, kindSent: unknown): Promise<{ bytes: Buffer; fileName: string }> {
  if (!mayView(actor)) throw perfForbidden();
  const kind = readExportKind(kindSent);
  if (kind === "ratings" && !mayConfigure(actor)) throw perfForbidden();
  const cycle = await loadCycle(prisma, cycleId);
  if (cycle.status === "DRAFT") throw perfState("This cycle is not open yet.");
  const records = (await loadRecords(prisma, { cycleId: cycle.id }, [cycle])).sort((a, b) => a.person.name.localeCompare(b.person.name));
  const lines = kind === "progress" ? progressLines(records, actor.id) : ratingLines(await loadRated(prisma, records.filter((r) => r.entry.userId !== actor.id || isPublished(r.facts.state))), levelsOf(cycle));
  // Written before the file is handed over (plan 8 D7).
  await audit(actor.id, "hr.performance_exported", "HrPerfCycle", cycle.id, { kind }, ipOf(actor));
  return { bytes: Buffer.from(UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL, "utf8"), fileName: `performance-${kind}-${cycle.periodStart}-${cycle.periodEnd}.csv` };
}
