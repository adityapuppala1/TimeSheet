/** Self review, manager review, the person's acknowledgement, and what HR can undo or leave out (programme phase 6 D10, D15, D16). */
import type { Prisma } from "@prisma/client";
import {
  hrPerfAcknowledgeSchema,
  hrPerfEntryReasonSchema,
  hrPerfReopenSchema,
  hrPerfReviewContentSchema,
  hrPerfReviewProblems,
  hrPerfReviewSaveSchema,
  hrPerfScore,
  hrPerfSelfContentSchema,
  hrPerfSelfProblems,
  hrPerfSelfSaveSchema,
  hrPerfVersionSchema,
  type HrPerfHrAction,
  type HrPerfReviewContent,
  type HrPerfSaved,
  type HrPerfScore,
  type HrPerfSelfContent
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { AppError } from "../../middleware/error.js";
import { assertNotErased, perfChanged, perfIncomplete, perfInvalid, perfNothingToRate, perfState, raiseBelow, saveUnderEntry, type HrPerfActor, type Tx } from "./core.js";
import { actOnEntry, assertOpen, assertPerfMay, assertVersion, auditEntry, findEntry, type PerfNeed } from "./entry-access.js";
import { perfNotices, tell } from "./notices.js";
import { goalsOf, loadRecord, recordCompetencies, relationTo, type PerfRecord } from "./records.js";
import { goalsSettledBlock, mayLeaveGoalsOut, mayLeaveOut, mayWithdrawResult, ratedItems, reopenParts, reviewBlock, selfBlock, type PerfFacts, type PerfItems } from "./rules.js";
import { perfWorkFacts } from "./work-facts.js";

type Kind = "SELF" | "MANAGER";
type Ratings = Pick<HrPerfSelfContent, "goals" | "competencies">;

export const EMPTY_SELF: HrPerfSelfContent = { goals: [], competencies: [], highlights: "", support: "" };
export const EMPTY_REVIEW: HrPerfReviewContent = { goals: [], competencies: [], strengths: "", improvements: "", development: "", promotion: { suggested: false, note: "" } };

const readReview = async (db: Tx, entryId: string, kind: Kind) => {
  const row = await db.hrPerfReview.findUnique({ where: { entryId_kind: { entryId, kind } }, select: { id: true, version: true, status: true, content: true } });
  if (!row) throw perfChanged();
  return row;
};

/** A rating above the cycle's scale cannot be typed on screen, so it is refused rather than cut. */
function assertInScale(content: Ratings, record: PerfRecord): void {
  const levels = record.cycle.scale?.levels.length ?? 0;
  if ([...content.goals, ...content.competencies].some((r) => r.rating !== null && r.rating > levels)) throw perfInvalid("Choose a rating of this cycle's scale.");
}

/** A draft save (D21): indexed reads, then one conditional UPDATE under the entry's shared lock. No audit. */
async function saveDraft(actor: HrPerfActor, entryId: string, kind: Kind, need: PerfNeed, block: (f: PerfFacts) => AppError | null, version: number, content: Ratings): Promise<HrPerfSaved> {
  const entry = await findEntry(entryId);
  assertPerfMay(relationTo(actor, entry), need);
  const record = await loadRecord(prisma, entry.id);
  if (!record) throw perfChanged();
  assertNotErased(record.entry);
  assertOpen(block(record.facts));
  assertInScale(content, record);
  const savedAt = new Date();
  const data = { content: content as unknown as Prisma.InputJsonValue, savedAt, version: version + 1 };
  await saveUnderEntry(entry.id, (tx) => tx.hrPerfReview.updateMany({ where: { entryId: entry.id, kind, version, status: "DRAFT" }, data }));
  return { version: version + 1, savedAt: savedAt.toISOString() };
}

export async function savePerfSelf(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfSaved> {
  const { version, content } = hrPerfSelfSaveSchema.parse(body);
  return saveDraft(actor, entryId, "SELF", "PERSON", selfBlock, version, content);
}

export async function savePerfReview(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfSaved> {
  const { version, content } = hrPerfReviewSaveSchema.parse(body);
  return saveDraft(actor, entryId, "MANAGER", "REVIEWER", reviewBlock, version, content);
}

/** What is rated, with goals and competencies that are no longer part of it taken out of the content. */
async function itemsOf(tx: Tx, r: PerfRecord): Promise<PerfItems> {
  const sheet = await tx.hrPerfSheet.findUnique({ where: { entryId: r.entry.id }, select: { sentGoals: true } });
  const items = ratedItems(r.facts, goalsOf(sheet?.sentGoals), recordCompetencies(r));
  if (items.goals.length + items.competencies.length === 0) throw perfNothingToRate();
  return items;
}
function onlyRated<T extends Ratings>(content: T, items: PerfItems): T {
  const [goals, skills] = [new Set(items.goals.map((g) => g.id)), new Set(items.competencies.map((c) => c.id))];
  return { ...content, goals: content.goals.filter((g) => goals.has(g.goalId)), competencies: content.competencies.filter((c) => skills.has(c.competencyId)) };
}

/** The server's own calculation: a score that was sent is never read (the body has no place for one). */
export function scoreOf(cycle: { goalsWeight: number; competenciesWeight: number }, items: PerfItems, content: Ratings): HrPerfScore {
  const goal = new Map(content.goals.map((g) => [g.goalId, g.rating]));
  const skill = new Map(content.competencies.map((c) => [c.competencyId, c.rating]));
  return hrPerfScore({
    goalsWeight: items.goals.length === 0 ? 0 : cycle.goalsWeight,
    competenciesWeight: cycle.competenciesWeight,
    goals: items.goals.map((g) => ({ weight: g.weight, rating: goal.get(g.id) ?? null })),
    competencies: items.competencies.map((c) => ({ rating: skill.get(c.id) ?? null }))
  });
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

export async function submitPerfSelf(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version } = hrPerfVersionSchema.parse(body);
  const record = await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    assertOpen(selfBlock(r.facts) ?? goalsSettledBlock(r.facts));
    const row = await readReview(tx, r.entry.id, "SELF");
    assertVersion(row.version, version);
    const items = await itemsOf(tx, r);
    const content = onlyRated(hrPerfSelfContentSchema.parse(row.content ?? EMPTY_SELF), items);
    const problems = hrPerfSelfProblems(content, items);
    if (problems.length > 0) throw perfIncomplete(problems);
    await tx.hrPerfReview.update({ where: { id: row.id }, data: { status: "SUBMITTED", content: json(content), score: json(scoreOf(r.cycle.config, items, content)), byId: actor.id, submittedAt: new Date(), returnedNote: null, version: { increment: 1 } }, select: { id: true } });
    await tx.hrPerfSheet.updateMany({ where: { entryId: r.entry.id }, data: { version: { increment: 1 } } });
    await auditEntry(tx, actor, "self_submitted", r);
    return r;
  });
  tell([record.entry.reviewerId], perfNotices.selfSent(record.cycle.name, record.entry.id));
}

export async function submitPerfReview(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version } = hrPerfVersionSchema.parse(body);
  const entry = await findEntry(entryId);
  assertPerfMay(relationTo(actor, entry), "REVIEWER");
  const cycle = await prisma.hrPerfCycle.findUnique({ where: { id: entry.cycleId }, select: { periodStart: true, periodEnd: true } });
  if (!cycle) throw perfChanged();
  // Before the locks: it reads a period of tickets and hours.
  const workFacts = await perfWorkFacts(entry.userId, cycle.periodStart, cycle.periodEnd);
  await actOnEntry(actor, entryId, "REVIEWER", async (tx, r) => {
    assertOpen(reviewBlock(r.facts) ?? goalsSettledBlock(r.facts));
    const row = await readReview(tx, r.entry.id, "MANAGER");
    assertVersion(row.version, version);
    const items = await itemsOf(tx, r);
    const content = onlyRated(hrPerfReviewContentSchema.parse(row.content ?? EMPTY_REVIEW), items);
    const problems = hrPerfReviewProblems(content, items);
    if (problems.length > 0) throw perfIncomplete(problems);
    const score = scoreOf(r.cycle.config, items, content);
    if (score.rating === null || !score.complete) throw perfNothingToRate();
    // The late saves of everything below fail from here on.
    await raiseBelow(tx, [r.entry.id]);
    await tx.hrPerfReview.update({ where: { id: row.id }, data: { status: "SUBMITTED", content: json(content), score: json(score), workFacts: json(workFacts), byId: actor.id, submittedAt: new Date() }, select: { id: true } });
    await tx.hrPerfEntry.update({ where: { id: r.entry.id }, data: { finalRating: score.rating, version: { increment: 1 } }, select: { id: true } });
    await auditEntry(tx, actor, "review_submitted", r);
  });
}

/** "I have read this", once. Open after the cycle is closed too. */
export async function acknowledgePerfResult(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { comment, publishedAt } = hrPerfAcknowledgeSchema.parse(body);
  await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    if (r.facts.state !== "PUBLISHED") throw perfState("There is no result to confirm, or you did it already.");
    // Taken back, corrected and published again since they opened the page: they have not read this one.
    if (r.entry.publishedAt?.getTime() !== Date.parse(publishedAt)) throw perfChanged();
    await tx.hrPerfEntry.update({ where: { id: r.entry.id }, data: { state: "ACKNOWLEDGED", acknowledgedAt: new Date(), acknowledgementComment: comment, version: { increment: 1 } }, select: { id: true } });
    await auditEntry(tx, actor, "acknowledged", r);
  });
}

/* ---------- What HR does, always with a reason ---------- */

export interface StoredHrNote {
  what: HrPerfHrAction;
  reason: string;
  at: string;
  byId: string;
}
export const hrNotesOf = (stored: unknown): StoredHrNote[] => (Array.isArray(stored) ? (stored as StoredHrNote[]) : []);

/** The entry's change and HR's note about it, in one update that raises the entry's version. */
async function hrChange(tx: Tx, actor: HrPerfActor, r: PerfRecord, what: HrPerfHrAction, reason: string, data: Prisma.HrPerfEntryUpdateInput): Promise<void> {
  const row = await tx.hrPerfEntry.findUnique({ where: { id: r.entry.id }, select: { hrNotes: true } });
  const note: StoredHrNote = { what, reason, at: new Date().toISOString(), byId: actor.id };
  await tx.hrPerfEntry.update({ where: { id: r.entry.id }, data: { ...data, hrNotes: json([...hrNotesOf(row?.hrNotes), note]), version: { increment: 1 } }, select: { id: true } });
}

const NOT_NOW = "This is not possible at this point of the review.";

export async function reopenPerfPart(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, part, reason } = hrPerfReopenSchema.parse(body);
  const record = await actOnEntry(actor, entryId, "HR", async (tx, r) => {
    assertVersion(r.entry.version, version);
    if (!reopenParts(r.facts).includes(part)) throw perfState(NOT_NOW);
    const where = { entryId: r.entry.id };
    if (part === "GOALS") {
      await tx.hrPerfSheet.update({ where, data: { status: "RETURNED", decidedAt: new Date(), decidedById: actor.id, note: reason, version: { increment: 1 } }, select: { entryId: true } });
      // A change of goals that are open again has nothing left to change.
      await tx.hrPerfGoalChange.updateMany({ where: { ...where, status: "PENDING" }, data: { status: "WITHDRAWN", decidedAt: new Date() } });
    } else {
      const kind: Kind = part === "SELF" ? "SELF" : "MANAGER";
      await tx.$executeRaw`UPDATE \`HrPerfReview\` SET status = 'DRAFT', score = NULL, workFacts = NULL, submittedAt = NULL, byId = NULL, returnedNote = ${reason}, version = version + 1 WHERE entryId = ${r.entry.id} AND kind = ${kind}`;
    }
    await hrChange(tx, actor, r, `REOPENED_${part}`, reason, part === "REVIEW" ? { finalRating: null } : {});
    await auditEntry(tx, actor, "reopened", r, { part });
    return r;
  });
  tell([part === "REVIEW" ? record.entry.reviewerId : record.entry.userId], perfNotices.reopened(record.cycle.name, record.entry.id));
}

export async function leaveOutPerfEntry(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, reason } = hrPerfEntryReasonSchema.parse(body);
  await actOnEntry(actor, entryId, "HR", async (tx, r) => {
    assertVersion(r.entry.version, version);
    if (!mayLeaveOut(r.facts)) throw perfState(NOT_NOW);
    await hrChange(tx, actor, r, "LEFT_OUT", reason, { state: "LEFT_OUT" });
    await raiseBelow(tx, [r.entry.id]);
    await auditEntry(tx, actor, "left_out", r);
  });
}

export async function leaveOutPerfGoals(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, reason } = hrPerfEntryReasonSchema.parse(body);
  await actOnEntry(actor, entryId, "HR", async (tx, r) => {
    assertVersion(r.entry.version, version);
    if (!mayLeaveGoalsOut(r.facts)) throw perfState(NOT_NOW);
    if (recordCompetencies(r).length === 0) throw perfNothingToRate();
    await hrChange(tx, actor, r, "GOALS_LEFT_OUT", reason, { goalsLeftOut: true });
    // What waited for a decision has nothing left to decide.
    const closed = r.facts.sheet === "SUBMITTED" ? { status: "RETURNED", decidedAt: new Date(), decidedById: actor.id } : {};
    await tx.hrPerfSheet.updateMany({ where: { entryId: r.entry.id }, data: { ...closed, version: { increment: 1 } } });
    await tx.hrPerfGoalChange.updateMany({ where: { entryId: r.entry.id, status: "PENDING" }, data: { status: "WITHDRAWN", decidedAt: new Date() } });
    await auditEntry(tx, actor, "goals_left_out", r);
  });
}

/** The person is told. The rating is open again for calibration; publishing needs it locked again. */
export async function withdrawPerfResult(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, reason } = hrPerfEntryReasonSchema.parse(body);
  const record = await actOnEntry(actor, entryId, "HR", async (tx, r) => {
    assertVersion(r.entry.version, version);
    if (!mayWithdrawResult(r.facts)) throw perfState(NOT_NOW);
    await hrChange(tx, actor, r, "RESULT_TAKEN_BACK", reason, { state: "ACTIVE", publishedAt: null, lockedAt: null, acknowledgedAt: null, acknowledgementComment: null });
    await auditEntry(tx, actor, "result_taken_back", r);
    return r;
  });
  tell([record.entry.userId], perfNotices.takenBack(record.cycle.name, record.entry.id));
}
