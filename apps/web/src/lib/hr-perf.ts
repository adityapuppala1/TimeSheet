/**
 * Pure rules for Performance (HRMS programme phase 6): menus, wording, the steps line, the weight total and what a
 * form holds. Contract: packages/shared/src/hrms-performance.ts. Nothing here decides who may see or do what: the
 * server's `can` flags and null parts do that.
 */
import {
  HR_PERF_STEP_LABELS,
  hrPerfGoalProblems,
  type HrPerfAccess,
  type HrPerfEntryView,
  type HrPerfGoal,
  type HrPerfGoalView,
  type HrPerfMine,
  type HrPerfPhases,
  type HrPerfReviewContent,
  type HrPerfScale,
  type HrPerfSelfContent,
  type HrPerfSheetStatus,
  type HrPerfStep
} from "@timesheet/shared";
import { longDay } from "./hr-requisitions";

/* ---------- Menu ---------- */

export interface PerfMenus {
  mine: boolean;
  reviews: boolean;
  cycles: boolean;
}

export function perfMenus(access: HrPerfAccess | undefined): PerfMenus {
  return { mine: access?.mine === true, reviews: access?.reviews === true, cycles: access?.cycles === true };
}

/* ---------- Errors ---------- */

export function errorCode(error: unknown): unknown {
  return (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
}

/** A lost race: the answer offers "Load the latest" instead of asking to press the button again. */
export function isStale(error: unknown): boolean {
  const code = errorCode(error);
  return code === "HR_PERF_CHANGED" || code === "HR_PERF_SETTINGS_CHANGED" || code === "HR_PERF_STATE";
}

/** Access lost or nothing there: the answer becomes "nothing", so the old text is dropped. Any other failure keeps it. */
export function goneAsNull(error: unknown): null {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (status === 403 || status === 404) return null;
  throw error;
}

/** The problems of a 422 answer, by path. */
export function serverProblems(error: unknown): Record<string, string> {
  const list = (error as { response?: { data?: { problems?: unknown } } } | null)?.response?.data?.problems;
  return Array.isArray(list) ? problemMap(list as Array<{ path: string; message: string }>) : {};
}

export function problemMap(problems: ReadonlyArray<{ path: string; message: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of problems) out[p.path] ??= p.message;
  return out;
}

/* ---------- Dates and steps ---------- */

export function periodLabel(start: string, end: string): string {
  const month = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const from = start.slice(0, 4) === end.slice(0, 4) ? month(start) : `${month(start)} ${start.slice(0, 4)}`;
  return `${from} to ${month(end)} ${end.slice(0, 4)}`;
}

export type StepMark = "done" | "now" | "later";
export interface PerfStepItem {
  id: string;
  label: string;
  hint: string;
  mark: StepMark;
}

/** The steps of one cycle as one person stands in it, in the order they happen. */
export function entrySteps(entry: HrPerfEntryView): PerfStepItem[] {
  const { phases } = entry.cycle;
  const sheet = entry.sheet?.status;
  const approved = sheet === "APPROVED";
  const published = entry.state === "PUBLISHED" || entry.state === "ACKNOWLEDGED";
  const selfDone = entry.self?.status === "SUBMITTED";
  const reviewDone = published || entry.review?.status === "SUBMITTED";
  // The self review or the review can be written now, so the time of check-ins is over for this reader.
  const writing = entry.can.editSelf || entry.can.editReview;
  const items: Array<{ id: string; label: string; hint: string; done: boolean }> = [];
  if (phases.GOALS && !entry.goalsLeftOut) {
    items.push({ id: "draft", label: "Draft goals", hint: `By ${longDay(phases.GOALS.dueOn)}`, done: sheet === "SUBMITTED" || approved });
    items.push({ id: "approve", label: "Manager approves", hint: `By ${longDay(phases.GOALS.dueOn)}`, done: approved });
    items.push({ id: "check", label: "Check-ins", hint: "Any time", done: selfDone || reviewDone || writing });
  }
  if (phases.SELF) items.push({ id: "self", label: HR_PERF_STEP_LABELS.SELF, hint: `By ${longDay(phases.SELF.dueOn)}`, done: selfDone || reviewDone });
  items.push({ id: "review", label: HR_PERF_STEP_LABELS.REVIEW, hint: `By ${longDay(phases.REVIEW.dueOn)}`, done: reviewDone });
  items.push({ id: "publish", label: "Result", hint: longDay(entry.cycle.publishOn), done: published });
  const now = items.findIndex((i) => !i.done);
  return items.map((i, at) => ({ id: i.id, label: i.label, hint: i.hint, mark: stepMark(i.done, at === now) }));
}

function stepMark(done: boolean, current: boolean): StepMark {
  if (done) return "done";
  return current ? "now" : "later";
}

export const phaseSteps = ["GOALS", "SELF", "PEER", "REVIEW", "CALIBRATION"] as const satisfies readonly HrPerfStep[];
export function phaseLine(phases: HrPerfPhases): Array<{ step: HrPerfStep; startsOn: string; dueOn: string }> {
  return phaseSteps.flatMap((step) => {
    const at = phases[step];
    return at ? [{ step, ...at }] : [];
  });
}

/* ---------- Goals ---------- */

export function weightTotal(goals: ReadonlyArray<{ weight: number }>): number {
  return goals.reduce((sum, g) => sum + g.weight, 0);
}

export function weightMessage(goals: readonly HrPerfGoal[], period: { start: string; end: string }): { ready: boolean; text: string } {
  const total = weightTotal(goals);
  if (total < 100) return { ready: false, text: `Add ${100 - total}% more` };
  if (total > 100) return { ready: false, text: `Remove ${total - 100}%` };
  if (hrPerfGoalProblems(goals, period).length > 0) return { ready: false, text: "Some goals need more detail" };
  return { ready: true, text: "Ready to send" };
}

/** A goal as it is saved, without what the server adds for showing it. */
export function plainGoal(g: HrPerfGoal | HrPerfGoalView): HrPerfGoal {
  return { id: g.id, title: g.title, description: g.description, category: g.category, weight: g.weight, measure: g.measure, dueOn: g.dueOn, link: g.link };
}

export function newGoal(id: string): HrPerfGoal {
  return { id, title: "", description: "", category: "", weight: 0, measure: "", dueOn: null, link: null };
}

export const SHEET_VARIANT: Record<HrPerfSheetStatus, "muted" | "warning" | "destructive" | "success"> = { DRAFT: "muted", SUBMITTED: "warning", RETURNED: "destructive", APPROVED: "success" };

/** Text split around the gaps the AI left, "[how many]", so they can be marked. */
export function gapParts(text: string): Array<{ text: string; gap: boolean }> {
  return text.split(/(\[[^[\]]{0,80}\])/).filter(Boolean).map((part) => ({ text: part, gap: part.startsWith("[") && part.endsWith("]") }));
}

/* ---------- Reviews ---------- */

export function levelName(scale: HrPerfScale, rating: number | null): string {
  if (rating === null) return "Not rated";
  return scale.levels[rating - 1]?.label ?? String(rating);
}

export function score2(n: number | null): string {
  return n === null ? "-" : n.toFixed(2);
}

/** The goals a review rates: the approved ones. */
export function ratedGoals(entry: HrPerfEntryView): HrPerfGoalView[] {
  if (entry.goalsLeftOut || entry.sheet?.status !== "APPROVED") return [];
  return entry.sheet.goals;
}

const itemsOf = (entry: HrPerfEntryView, content: Pick<HrPerfSelfContent, "goals" | "competencies"> | undefined) => ({
  goals: ratedGoals(entry).map((g) => content?.goals.find((x) => x.goalId === g.id) ?? { goalId: g.id, rating: null, comment: "" }),
  competencies: entry.competencies.map((c) => content?.competencies.find((x) => x.competencyId === c.id) ?? { competencyId: c.id, rating: null })
});

/** One line per goal and competency, keeping what was saved. */
export function selfForm(entry: HrPerfEntryView): HrPerfSelfContent {
  const saved = entry.self?.content;
  return { ...itemsOf(entry, saved), highlights: saved?.highlights ?? "", support: saved?.support ?? "" };
}

export function reviewForm(entry: HrPerfEntryView): HrPerfReviewContent {
  const saved = entry.review?.content;
  return {
    ...itemsOf(entry, saved),
    strengths: saved?.strengths ?? "",
    improvements: saved?.improvements ?? "",
    development: saved?.development ?? "",
    promotion: saved?.promotion ?? { suggested: false, note: "" }
  };
}

/* ---------- My goals ---------- */

/** The cycle My goals opens first: the newest one still being worked on, else the newest. */
export function currentEntry(entries: HrPerfMine["entries"]): HrPerfMine["entries"][number] | null {
  return entries.find((e) => e.cycle.status === "OPEN" && e.state === "ACTIVE") ?? entries[0] ?? null;
}
