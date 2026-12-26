/**
 * The rules of one entry without a database (programme phase 6 D7 to D16): which step is open, what blocks an action, what is
 * overdue, whether a result can be published, and what there is to rate. Screens and writes both ask here, so a `can` flag and
 * the refusal behind it cannot drift apart. Days are "YYYY-MM-DD" text of the server's zone.
 */
import {
  hrPerfCompetenciesFor,
  type HrPerfCompetency,
  type HrPerfCycleInput,
  type HrPerfEntryState,
  type HrPerfGoal,
  type HrPerfPeerRules,
  type HrPerfPhases,
  type HrPerfRatedItems,
  type HrPerfReopenPart,
  type HrPerfSheetStatus,
  type HrPerfStep,
  type HrPerfStepDates
} from "@timesheet/shared";
import type { AppError } from "../../middleware/error.js";
import { perfChangeWaiting, perfGoalsNotApproved, perfNotStarted, perfSelfWaiting, perfState } from "./core.js";

export interface PerfFacts {
  today: string;
  cycleStatus: string;
  phases: HrPerfPhases;
  state: HrPerfEntryState;
  personActive: boolean;
  /** Its texts and ratings were erased (D22): nothing can be done with it any more. */
  erased: boolean;
  goalsLeftOut: boolean;
  locked: boolean;
  sheet: HrPerfSheetStatus;
  selfDone: boolean;
  reviewDone: boolean;
  changeWaiting: boolean;
}

export const hasStarted = (step: HrPerfStepDates | null, today: string) => step !== null && step.startsOn <= today;
export const isOver = (step: HrPerfStepDates | null, today: string) => step !== null && step.dueOn < today;

const notOpen = () => perfState("This review is finished, or the person was left out.");
export const isOpen = (f: PerfFacts) => f.cycleStatus === "OPEN" && f.state === "ACTIVE" && !f.erased;

/** Goals are part of this person's review. */
export const hasGoals = (f: Pick<PerfFacts, "phases" | "goalsLeftOut">) => f.phases.GOALS !== null && !f.goalsLeftOut;

/* Each answers the refusal, or null when the action is open. */

export function goalsBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (!hasGoals(f)) return perfState("Goals are not part of this review.");
  if (!hasStarted(f.phases.GOALS, f.today)) return perfNotStarted();
  if (f.sheet !== "DRAFT" && f.sheet !== "RETURNED") return perfState("These goals were sent already.");
  return null;
}

export function withdrawGoalsBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  return f.sheet === "SUBMITTED" ? null : perfState("These goals are not waiting for a decision.");
}

function ratingBegun(f: PerfFacts): AppError | null {
  return f.selfDone || f.reviewDone ? perfState("The goals are already being reviewed.") : null;
}

export function changeBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (!hasGoals(f) || f.sheet !== "APPROVED") return perfGoalsNotApproved();
  return ratingBegun(f) ?? (f.changeWaiting ? perfChangeWaiting() : null);
}

export function checkInBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (!hasGoals(f) || f.sheet !== "APPROVED") return perfGoalsNotApproved();
  return f.reviewDone ? perfState("The manager review is already submitted.") : null;
}

export function selfBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (f.phases.SELF === null) return perfState("There is no self review in this cycle.");
  if (!hasStarted(f.phases.SELF, f.today)) return perfNotStarted();
  if (f.reviewDone) return perfState("The manager review is already submitted.");
  return f.selfDone ? perfState("The self review is already submitted.") : null;
}

/** What has to be settled about the goals before anybody can submit ratings of them. */
export function goalsSettledBlock(f: PerfFacts): AppError | null {
  if (!hasGoals(f)) return null;
  if (f.sheet !== "APPROVED") return perfGoalsNotApproved();
  return f.changeWaiting ? perfChangeWaiting() : null;
}

export function reviewBlock(f: PerfFacts): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (f.reviewDone) return perfState("The manager review is already submitted.");
  if (!hasStarted(f.phases.REVIEW, f.today)) return perfNotStarted();
  if (hasGoals(f) && f.sheet !== "APPROVED") return perfGoalsNotApproved();
  if (f.phases.SELF !== null && !f.selfDone && !isOver(f.phases.SELF, f.today)) return perfSelfWaiting();
  return null;
}

export function peersBlock(f: PerfFacts, peer: HrPerfPeerRules | null): AppError | null {
  if (!isOpen(f)) return notOpen();
  if (f.phases.PEER === null || peer === null) return perfState("There is no peer feedback in this cycle.");
  if (f.reviewDone) return perfState("The manager review is already submitted.");
  return peer.anonymous && isOver(f.phases.PEER, f.today) ? perfState("The due date for peer feedback has passed.") : null;
}

/** Can a peer still write? Also what "Closed" means to them. */
export function peerAnswerBlock(f: PerfFacts, peer: HrPerfPeerRules | null): AppError | null {
  const block = peersBlock(f, peer);
  if (block) return perfState("This feedback request is closed.");
  return hasStarted(f.phases.PEER, f.today) ? null : perfNotStarted();
}

/** Reopening goes backwards, one part at a time: what builds on a part is reopened before it. */
export function reopenParts(f: PerfFacts): HrPerfReopenPart[] {
  if (!isOpen(f)) return [];
  if (f.reviewDone) return f.locked ? [] : ["REVIEW"];
  if (f.selfDone) return ["SELF"];
  return hasGoals(f) && f.sheet === "APPROVED" ? ["GOALS"] : [];
}

export const mayLeaveGoalsOut = (f: PerfFacts) => isOpen(f) && hasGoals(f) && !f.reviewDone;
export const mayLeaveOut = (f: PerfFacts) => isOpen(f);
export const isPublished = (state: string) => state === "PUBLISHED" || state === "ACKNOWLEDGED";
export const mayWithdrawResult = (f: PerfFacts) => f.cycleStatus === "OPEN" && isPublished(f.state) && !f.erased;

/** D15. `lockedOtherwise`: nobody but the person themselves could calibrate them (D4), so their manager's rating stands. */
export const isReady = (f: PerfFacts, lockedOtherwise = false) => isOpen(f) && f.personActive && f.reviewDone && (f.phases.CALIBRATION === null || f.locked || lockedOtherwise);
/** Counted as missing on publishing: a leaver is not (D16). */
export const isMissing = (f: PerfFacts, lockedOtherwise = false) => isOpen(f) && f.personActive && !isReady(f, lockedOtherwise);

/** Steps past their due date. Never for a leaver or somebody left out. Peer feedback is counted for the cycle, never per person. */
export function overdueSteps(f: PerfFacts): HrPerfStep[] {
  if (!isOpen(f) || !f.personActive) return [];
  const late: HrPerfStep[] = [];
  if (hasGoals(f) && f.sheet !== "APPROVED" && isOver(f.phases.GOALS, f.today)) late.push("GOALS");
  if (!f.selfDone && !f.reviewDone && isOver(f.phases.SELF, f.today)) late.push("SELF");
  if (!f.reviewDone && isOver(f.phases.REVIEW, f.today)) late.push("REVIEW");
  return late;
}

/** What the person has to do next themselves. */
export function nextStep(f: PerfFacts): { step: HrPerfStep; dueOn: string } | null {
  if (!isOpen(f)) return null;
  const { GOALS, SELF } = f.phases;
  if (GOALS && hasGoals(f) && (f.sheet === "DRAFT" || f.sheet === "RETURNED")) return { step: "GOALS", dueOn: GOALS.dueOn };
  return SELF && !f.selfDone && !f.reviewDone ? { step: "SELF", dueOn: SELF.dueOn } : null;
}

/* ---------- What is rated ---------- */

export interface PerfItems extends HrPerfRatedItems {
  goals: HrPerfGoal[];
  competencies: HrPerfCompetency[];
}

export function competenciesOf(cycle: Pick<HrPerfCycleInput, "competenciesWeight">, all: readonly HrPerfCompetency[], gradeId: string | null): HrPerfCompetency[] {
  return cycle.competenciesWeight === 0 ? [] : hrPerfCompetenciesFor(all, gradeId);
}

/** The approved goals (none when they do not count) and the person's competencies. */
export function ratedItems(f: PerfFacts, approved: readonly HrPerfGoal[] | null, competencies: HrPerfCompetency[]): PerfItems {
  return { goals: hasGoals(f) && f.sheet === "APPROVED" ? [...(approved ?? [])] : [], competencies };
}

/** Three reminders at most (D19): some days before, on the day, then weekly. */
export function reminderDays(dueOn: string, daysBefore: number): string[] {
  const at = (days: number) => new Date(Date.parse(`${dueOn}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return [...new Set([-daysBefore, 0, 7, 14])].map((d) => at(d)).slice(0, 3);
}
/** The reminder that is due now, or null. Two days of grace, so a server that was off on the day still sends it. */
export function reminderDue(dueOn: string, daysBefore: number, today: string): string | null {
  const last = reminderDays(dueOn, daysBefore).filter((d) => d <= today).at(-1);
  return last !== undefined && (Date.parse(today) - Date.parse(last)) / 86_400_000 <= 2 ? last : null;
}
