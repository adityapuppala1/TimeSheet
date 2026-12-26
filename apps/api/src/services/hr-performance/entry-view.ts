/** One person in a cycle, as the caller may see it (programme phase 6, "Who sees what"). Every part goes through perfVisible. */
import {
  HR_PERF_DEFAULT_SETTINGS,
  type HrOrgPerson,
  type HrPerfCheckInStatus,
  type HrPerfCheckInView,
  type HrPerfEntryView,
  type HrPerfGoalChangeView,
  type HrPerfPeerSummary,
  type HrPerfResult,
  type HrPerfReviewContent,
  type HrPerfReviewView,
  type HrPerfScale,
  type HrPerfScore,
  type HrPerfSelfContent,
  type HrPerfSelfView,
  type HrPerfSheetView,
  type HrPerfWorkFacts
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrPerformanceAiOn, type HrPerformanceAi } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { iso, perfEntryNotFound, type HrPerfActor } from "./core.js";
import { linkedTargets } from "./goals.service.js";
import { loadPeers, peerPeople, peersDue, peerSummary } from "./peers.service.js";
import { goalsOf, loadRecord, recordCompetencies, relationTo, stageOf, type PerfRecord } from "./records.js";
import { EMPTY_REVIEW, EMPTY_SELF, hrNotesOf } from "./reviews.service.js";
import { changeBlock, checkInBlock, goalsBlock, isOpen, isPublished, mayLeaveGoalsOut, mayLeaveOut, mayWithdrawResult, peersBlock, reopenParts, reviewBlock, selfBlock, withdrawGoalsBlock } from "./rules.js";
import { getHrPerfSettings, hasPerfAdvanced } from "./settings.js";
import { perfVisible, type PerfRelation, type PerfVisible } from "./visibility.js";
import { perfWorkFacts } from "./work-facts.js";

const CHECK_INS_SHOWN = 20;
/** A plan may be drafted this long after the result (D17). */
export const PLAN_AFTER_RESULT_DAYS = 180;

export const mayPlanFrom = (record: PerfRecord, now = new Date()) =>
  (record.cycle.status === "OPEN" && record.facts.state === "ACTIVE") ||
  (isPublished(record.facts.state) && record.entry.publishedAt !== null && now.getTime() - record.entry.publishedAt.getTime() <= PLAN_AFTER_RESULT_DAYS * 86_400_000);

type PersonOf = (id: string | null) => HrOrgPerson | null;

async function loadTexts(entryId: string) {
  const where = { entryId };
  const [entry, sheet, changes, checkIns, reviews, ratings] = await Promise.all([
    prisma.hrPerfEntry.findUnique({ where: { id: entryId }, select: { finalRating: true, acknowledgementComment: true, hrNotes: true } }),
    prisma.hrPerfSheet.findUnique({ where, select: { version: true, goals: true, sentGoals: true, submittedAt: true, decidedAt: true, decidedById: true, note: true } }),
    prisma.hrPerfGoalChange.findMany({ where, select: { id: true, status: true, reason: true, beforeGoals: true, afterGoals: true, requestedAt: true, decidedAt: true, decidedById: true, note: true }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }] }),
    prisma.hrPerfCheckIn.findMany({ where, select: { id: true, goalId: true, byId: true, progress: true, status: true, comment: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    prisma.hrPerfReview.findMany({ where, select: { kind: true, status: true, version: true, content: true, score: true, workFacts: true, byId: true, submittedAt: true, returnedNote: true } }),
    prisma.hrPerfRatingChange.findMany({ where, select: { byId: true, fromRating: true, toRating: true, reason: true, createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })
  ]);
  if (!entry || !sheet) throw perfEntryNotFound();
  return { entry, sheet, changes, checkIns, self: reviews.find((r) => r.kind === "SELF"), review: reviews.find((r) => r.kind === "MANAGER"), ratings };
}
type Texts = Awaited<ReturnType<typeof loadTexts>>;

const peopleIn = (t: Texts) => [t.sheet.decidedById, ...t.changes.map((c) => c.decidedById), ...t.checkIns.map((c) => c.byId), ...t.ratings.map((r) => r.byId), t.review?.byId ?? null, ...hrNotesOf(t.entry.hrNotes).map((n) => n.byId)];

function checkInsOf(t: Texts, goalId: string, personOf: PersonOf): HrPerfCheckInView[] {
  return t.checkIns
    .filter((c) => c.goalId === goalId)
    .slice(0, CHECK_INS_SHOWN)
    .map((c) => ({ id: c.id, goalId, at: c.createdAt.toISOString(), by: personOf(c.byId), progress: c.progress ?? 0, status: c.status as HrPerfCheckInStatus, comment: c.comment ?? "" }));
}

function changeOf(c: Texts["changes"][number], personOf: PersonOf): HrPerfGoalChangeView {
  return {
    id: c.id,
    status: c.status as HrPerfGoalChangeView["status"],
    reason: c.reason ?? "",
    before: goalsOf(c.beforeGoals),
    after: goalsOf(c.afterGoals),
    requestedAt: c.requestedAt.toISOString(),
    decidedAt: iso(c.decidedAt),
    decidedBy: personOf(c.decidedById),
    note: c.note ?? ""
  };
}

async function sheetView(record: PerfRecord, t: Texts, visible: PerfVisible, personOf: PersonOf): Promise<HrPerfSheetView | null> {
  if (visible.sheet === null) return null;
  const goals = goalsOf(visible.sheet === "OWN" ? t.sheet.goals : t.sheet.sentGoals);
  const linked = await linkedTargets(goals);
  // Reopened by HR: their reason is not for hr:view alone (HR's reasons).
  const reopened = hrNotesOf(t.entry.hrNotes).some((n) => n.what === "REOPENED_GOALS") && record.facts.sheet !== "APPROVED";
  const note = visible.hrReasons || visible.sheet === "OWN" || !reopened ? (t.sheet.note ?? "") : "";
  return {
    status: record.facts.sheet,
    version: t.sheet.version,
    goals: goals.map((g) => ({ ...g, linked: g.link === null ? null : (linked.get(`${g.link.kind}:${g.link.id}`) ?? null), checkIns: visible.checkIns ? checkInsOf(t, g.id, personOf) : [] })),
    submittedAt: iso(t.sheet.submittedAt),
    decidedAt: iso(t.sheet.decidedAt),
    decidedBy: personOf(t.sheet.decidedById),
    note,
    changes: visible.goalChanges ? t.changes.map((c) => changeOf(c, personOf)) : []
  };
}

function selfView(record: PerfRecord, t: Texts, visible: PerfVisible): HrPerfSelfView | null {
  if (!visible.self || record.facts.phases.SELF === null || !t.self) return null;
  return { status: record.self.status, version: t.self.version, submittedAt: iso(t.self.submittedAt), content: (t.self.content ?? EMPTY_SELF) as unknown as HrPerfSelfContent };
}

function reviewView(record: PerfRecord, t: Texts, visible: PerfVisible, personOf: PersonOf): HrPerfReviewView | null {
  if (!visible.review || !t.review) return null;
  const content = (t.review.content ?? EMPTY_REVIEW) as unknown as HrPerfReviewContent;
  return {
    status: record.review.status,
    version: t.review.version,
    submittedAt: iso(t.review.submittedAt),
    by: personOf(t.review.byId),
    content: { ...content, promotion: visible.promotion ? content.promotion : null },
    score: t.review.score as unknown as HrPerfScore | null,
    returnedNote: visible.hrReasons ? (t.review.returnedNote ?? "") : ""
  };
}

export function resultOf(scale: HrPerfScale | null, finalRating: number | null, scoreRating: number | null, entry: { publishedAt: Date | null; acknowledgedAt: Date | null }, comment: string): HrPerfResult | null {
  if (finalRating === null || entry.publishedAt === null) return null;
  return {
    finalRating,
    finalLabel: scale?.levels[finalRating - 1]?.label ?? String(finalRating),
    publishedAt: entry.publishedAt.toISOString(),
    adjusted: scoreRating !== null && scoreRating !== finalRating,
    acknowledgedAt: iso(entry.acknowledgedAt),
    acknowledgementComment: comment
  };
}

function resultView(record: PerfRecord, t: Texts, visible: PerfVisible): HrPerfResult | null {
  if (!visible.finalRating || !isPublished(record.facts.state)) return null;
  const score = t.review?.score as unknown as HrPerfScore | null | undefined;
  return resultOf(record.cycle.scale, t.entry.finalRating, score?.rating ?? null, record.entry, visible.acknowledgement === "FULL" ? (t.entry.acknowledgementComment ?? "") : "");
}

async function peersView(actor: HrPerfActor, record: PerfRecord, visible: PerfVisible): Promise<HrPerfPeerSummary | null> {
  const rules = record.cycle.config.peer;
  if (!visible.peerFeedback || !rules) return null;
  const rows = await loadPeers(prisma, record.entry.id);
  // An author who became the reviewer or an HR admin later: knowing their own text, they would know whose the others can be.
  if (rules.anonymous && peersDue(record) && rows.some((r) => r.authorId === actor.id && r.status === "SUBMITTED")) return null;
  return peerSummary(rules, rows, peersDue(record), await peerPeople(rows), visible.peersAsked);
}

/** As submitted, or the counts now while the review is open. */
async function factsView(record: PerfRecord, t: Texts, visible: PerfVisible): Promise<HrPerfWorkFacts | null> {
  if (!visible.workFacts) return null;
  // The person must not learn from frozen counts that their review is submitted, so theirs are frozen only once published.
  const frozen = visible.review ? (t.review?.workFacts as unknown as HrPerfWorkFacts | null | undefined) : null;
  return frozen ?? perfWorkFacts(record.entry.userId, record.cycle.periodStart, record.cycle.periodEnd);
}

export interface PerfSwitches {
  moduleOn: boolean;
  advanced: boolean;
  ai: HrPerformanceAi;
}
export async function perfSwitches(): Promise<PerfSwitches> {
  const [moduleOn, advanced] = await Promise.all([isHrmsModuleOn("performance"), hasPerfAdvanced()]);
  return { moduleOn, advanced, ai: moduleOn ? await hrPerformanceAiOn() : { goalWording: false, comment: false, gaps: false } };
}

const NO_ACTION: HrPerfEntryView["can"] = {
  editGoals: false,
  submitGoals: false,
  withdrawGoals: false,
  decideGoals: false,
  changeGoals: false,
  checkIn: false,
  editSelf: false,
  editReview: false,
  askPeers: false,
  acknowledge: false,
  reopen: [],
  leaveGoalsOut: false,
  leaveOut: false,
  withdrawResult: false,
  startPlan: false,
  aiGoalWording: false,
  aiComment: false,
  aiGaps: false
};

/** A sheet or a change of the goals waits for the reviewer's decision. */
const goalsWait = (f: PerfRecord["facts"]) => withdrawGoalsBlock(f) === null || (f.changeWaiting && isOpen(f));

/** What the caller may do now. The writes ask the same rules again, under the lock. */
export function perfCan(record: PerfRecord, who: PerfRelation, on: PerfSwitches): HrPerfEntryView["can"] {
  const f = record.facts;
  if (who.self) {
    const [edit, change] = [goalsBlock(f) === null, changeBlock(f) === null];
    return {
      ...NO_ACTION,
      editGoals: edit,
      submitGoals: edit,
      withdrawGoals: withdrawGoalsBlock(f) === null,
      changeGoals: change,
      checkIn: checkInBlock(f) === null,
      editSelf: selfBlock(f) === null,
      acknowledge: f.state === "PUBLISHED" && !f.erased,
      aiGoalWording: (edit || change) && on.ai.goalWording
    };
  }
  const staff = who.reviewer || who.config;
  const write = who.reviewer && reviewBlock(f) === null;
  return {
    ...NO_ACTION,
    decideGoals: who.reviewer && goalsWait(f),
    checkIn: who.reviewer && checkInBlock(f) === null,
    editReview: write,
    askPeers: staff && on.moduleOn && peersBlock(f, record.cycle.config.peer) === null,
    reopen: who.config ? reopenParts(f) : [],
    leaveGoalsOut: who.config && mayLeaveGoalsOut(f) && recordCompetencies(record).length > 0,
    leaveOut: who.config && mayLeaveOut(f),
    withdrawResult: who.config && mayWithdrawResult(f),
    startPlan: record.person.active && on.moduleOn && on.advanced && (who.config || (who.reviewer && mayPlanFrom(record))),
    aiComment: write && on.ai.comment,
    aiGaps: write && on.ai.gaps
  };
}

function viewedAs(who: PerfRelation): HrPerfEntryView["as"] {
  if (who.self) return "SELF";
  return who.reviewer ? "REVIEWER" : "HR";
}

export async function getPerfEntry(actor: HrPerfActor, entryId: string): Promise<HrPerfEntryView> {
  const record = await loadRecord(prisma, entryId);
  const view = record && (await perfEntryFor(actor, record));
  if (!view) throw perfEntryNotFound();
  // D23: HR opening somebody's submitted review, self or manager, is in the data access log; it is written before the answer.
  if (view.as === "HR" && (view.review || view.self)) await recordHrRecordView(actor, { area: "performance", entryId: view.id, cycleId: view.cycle.id, subjectUserId: record.entry.userId });
  return view;
}

/** The entry as `actor` may see it, or null when they may not know of it. Also what Download my data is made from. */
export async function perfEntryFor(actor: HrPerfActor, record: PerfRecord): Promise<HrPerfEntryView | null> {
  const settings = await getHrPerfSettings();
  const who = relationTo(actor, record.entry);
  const visible = perfVisible(who, stageOf(record, settings.hrReadsPublished));
  if (!visible) return null;
  const { entry, cycle, facts } = record;
  const [texts, on] = await Promise.all([loadTexts(entry.id), perfSwitches()]);
  const people = await loadHrOrgPeople(prisma, peopleIn(texts));
  const personOf: PersonOf = (id) => hrOrgPersonOf(people, id);
  const [sheet, peers, workFacts] = await Promise.all([facts.phases.GOALS === null ? null : sheetView(record, texts, visible, personOf), peersView(actor, record, visible), factsView(record, texts, visible)]);
  return {
    id: entry.id,
    // Calibration raises it: the person must not see that something happened before the result is published.
    version: who.self ? 0 : entry.version,
    as: viewedAs(who),
    person: record.person,
    designation: record.designation,
    reviewer: record.reviewer,
    cycle: { id: cycle.id, name: cycle.name, periodStart: cycle.periodStart, periodEnd: cycle.periodEnd, status: cycle.status as HrPerfEntryView["cycle"]["status"], phases: facts.phases, publishOn: cycle.publishOn, goalsWeight: cycle.config.goalsWeight, competenciesWeight: cycle.config.competenciesWeight },
    scale: cycle.scale ?? HR_PERF_DEFAULT_SETTINGS.scales[0],
    competencies: recordCompetencies(record).map(({ id, name, description }) => ({ id, name, description })),
    state: facts.state,
    goalsLeftOut: facts.goalsLeftOut,
    sheet,
    self: selfView(record, texts, visible),
    review: reviewView(record, texts, visible, personOf),
    peers,
    workFacts,
    result: resultView(record, texts, visible),
    ratingChanges: visible.ratingChanges ? texts.ratings.map((r) => ({ at: r.createdAt.toISOString(), by: personOf(r.byId), from: r.fromRating ?? 0, to: r.toRating ?? 0, reason: r.reason ?? "" })) : [],
    hrNotes: visible.hrReasons ? hrNotesOf(texts.entry.hrNotes).map((n) => ({ what: n.what, reason: n.reason, at: n.at, by: personOf(n.byId) })).reverse() : null,
    goalCategories: settings.goalCategories,
    can: perfCan(record, who, on)
  };
}
