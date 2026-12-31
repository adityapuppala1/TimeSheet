/** What the head and the figures of HR's phone dashboard say. */
import { HR_INSIGHT_FACTS, type HrInsightCard, type HrInsightDashboard, type HrInsightFactCode } from "@timesheet/shared";

/** The things themselves are counted, not the kinds of them. */
export function headline(d: Pick<HrInsightDashboard, "attention" | "attentionFailed">): { big: string; note: string | null } {
  const count = d.attention.reduce((sum, f) => sum + f.count, 0);
  const failed = d.attentionFailed.length > 0;
  if (count > 0) return { big: `${count} to look at`, note: failed ? "Not all could be read." : null };
  return { big: failed ? "Not all could be read" : "Nothing waits", note: null };
}

export const failedLine = (failed: HrInsightFactCode[]) => `Could not be loaded: ${failed.map((c) => HR_INSIGHT_FACTS[c].source).join(", ")}`;

function figure<T>(card: HrInsightCard<T> | null, label: string, to: string, value: (d: T) => number, hint: (d: T) => string | null) {
  if (!card) return null;
  if (card.state !== "READY") return { label, to, value: null, hint: null };
  return { label, to, value: value(card.data), hint: hint(card.data) };
}

/** Null when a card could not be read: it says so on its own tile, which figures cannot. */
export function figuresOf(d: HrInsightDashboard) {
  const all = [
    figure(d.headcount, "People", "/app/people", (x) => x.people, (x) => (x.approved ? `of ${x.approved} approved` : null)),
    figure(d.joiners, "Joined", "/app/people/onboarding", (x) => x.joined, (x) => `${x.stillToJoin} still to join`),
    figure(d.leavers, "Left", "/app/people/exits", (x) => x.left, (x) =>
      x.settlementsDueIn7Days === null ? `${x.stillToLeave} still to leave` : `${x.settlementsDueIn7Days} F&F due this week`
    ),
    figure(d.vacancies, "Vacant", "/app/people/organisation?tab=positions", (x) => x.vacant, (x) => (x.openJobs === null ? null : `${x.openJobs} jobs open`))
  ].filter((f) => f !== null);
  return all.length > 0 && all.every((f) => f.value !== null) ? all : null;
}
