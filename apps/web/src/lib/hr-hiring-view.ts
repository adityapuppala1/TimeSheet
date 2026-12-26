/**
 * Pure wording for the Hiring board and candidate page. Rules only: nothing here reads a résumé, scores or ranks.
 */
import { HR_BUILT_IN_SOURCE_LABELS, type HrApplicationCard, type HrApplicationEventView, type HrBoardView, type HrNamed, type HrPipelineStage } from "@timesheet/shared";
import { daysCount } from "./hr-hiring";
import { dayZone } from "./hr-requisitions";

/** "6 yrs · Referral", or the source alone when the experience is unknown. */
export function cardLine(card: Pick<HrApplicationCard, "experienceYears" | "source">): string {
  const years = card.experienceYears;
  if (years === null) return card.source.name;
  return `${years} ${years === 1 ? "yr" : "yrs"} · ${card.source.name}`;
}

/** How long they have been in this stage. */
export function stageAge(stageDays: number): string {
  return stageDays === 0 ? "New" : daysCount(stageDays);
}

export const NEXT_STEPS_MAX = 3;

/** The people past their reply time, longest wait first. */
export function nextSteps(board: HrBoardView): HrApplicationCard[] {
  return board.columns
    .flatMap((c) => c.items)
    .filter((i) => i.waiting)
    .sort((a, b) => b.stageDays - a.stageDays || a.appliedAt.localeCompare(b.appliedAt))
    .slice(0, NEXT_STEPS_MAX);
}

/** "9 Dec". */
export function shortDay(at: string): string {
  return new Date(at.length === 10 ? `${at}T12:00:00Z` : at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: dayZone(at) });
}

/** Stage id -> when it was last reached, from APPLIED and MOVED events (newest first). A stage with no event has no date. */
export function stageDates(events: readonly HrApplicationEventView[], stages: readonly HrPipelineStage[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (const event of events) {
    let stage: HrPipelineStage | undefined;
    if (event.kind === "APPLIED") stage = stages[0];
    if (event.kind === "MOVED") stage = stages.find((s) => s.name === event.to);
    if (stage) found[stage.id] ??= event.at;
  }
  return found;
}

function appliedSentence(source: HrNamed, by: string | undefined): string {
  if (source.id === "REFERRAL") return "Applied through a referral";
  if (source.id === "ADDED") return by ? `Added by ${by}` : HR_BUILT_IN_SOURCE_LABELS.ADDED;
  if (source.id === "IMPORT") return by ? `Imported by ${by}` : "Imported";
  if (source.id === "CAREERS") return "Applied through the careers page";
  return `Applied through ${source.name}`;
}

const SENTENCES = {
  APPLIED_AGAIN: "Applied again",
  NOTE: "Note",
  EMAILED: "Email sent",
  EMAIL_FAILED: "Email could not be sent",
  REJECTED: "Marked as not selected",
  REOPENED: "Reopened",
  WITHDRAWN: "Withdrawal recorded",
  HIRED: "Hired",
  FILE_ADDED: "File added",
  EVIDENCE_READ: "Résumé read by AI, asked for",
  MERGED: "Records merged",
  INTERVIEW_SET: "Interview arranged",
  INTERVIEW_MOVED: "Interview moved",
  INTERVIEW_OFF: "Interview cancelled",
  NO_SHOW: "Did not come to the interview, recorded",
  FEEDBACK_GIVEN: "Interview feedback given",
  FEEDBACK_REOPEN: "Interview feedback reopened",
  OFFER_ADVICE: "Offer advice given",
  OFFER_SENT: "Offer sent",
  OFFER_ACCEPTED: "Offer accepted",
  OFFER_DECLINED: "Offer declined",
  OFFER_WITHDRAWN: "Offer withdrawn",
  OFFER_EXPIRED: "Offer expired"
} as const;

/** One timeline entry as a sentence, with who did it. */
export function eventSentence(event: HrApplicationEventView, source: HrNamed): string {
  const by = event.by?.name;
  if (event.kind === "APPLIED") return appliedSentence(source, by);
  let what: string;
  if (event.kind === "MOVED") what = event.to ? `Moved to ${event.to}` : "Moved";
  else what = SENTENCES[event.kind];
  // "Applied again" and a failed email are nobody's doing.
  if (!by || event.kind === "APPLIED_AGAIN" || event.kind === "EMAIL_FAILED") return what;
  return `${what} by ${by}`;
}
