/**
 * Pure rules and words of the benefits screens. Nothing here adds money: every amount shown is one the server sent. Shares of a
 * nominee are not money, and are summed here only to tell the person while typing; the server checks them again.
 */
import {
  HR_BENEFIT_ONE_PLAN_KINDS,
  HR_BENEFIT_KIND_LABELS,
  hrBenefitCoverProblem,
  hrBenefitLevels,
  hrBenefitShareUnits,
  type HrBenefitChoiceDetail,
  type HrBenefitChoiceInput,
  type HrBenefitLaterChoice,
  type HrBenefitLevel,
  type HrBenefitMemberView,
  type HrBenefitNomineeInput,
  type HrBenefitOccasion,
  type HrBenefitOccasionView,
  type HrBenefitOffer,
  type HrBenefitPlanInfo,
  type HrBenefitStatus,
  type HrBenefitWindowState
} from "@timesheet/shared";
import { longDay } from "./hr-requisitions";
import { money, type Tone } from "./hr-support";

export const BENEFIT_TONES: Record<HrBenefitStatus, Tone> = { SUBMITTED: "info", APPROVED: "success", REJECTED: "destructive", WITHDRAWN: "muted", REPLACED: "muted" };
export const WINDOW_TONES: Record<HrBenefitWindowState, Tone> = { PLANNED: "info", OPEN: "success", CLOSED: "muted", CANCELLED: "muted" };
export const WINDOW_STATE_LABELS: Record<HrBenefitWindowState, string> = { PLANNED: "Not started", OPEN: "Open", CLOSED: "Over", CANCELLED: "Cancelled" };

/** The three amounts of one cover, apart and in words. An allowance shows only when there is one. */
export function amountRows(a: { currency: string; employee: string; employer: string; allowance: string }): Array<[string, string]> {
  const rows: Array<[string, string]> = [["You pay, a month", money(a.employee, a.currency)], ["Company pays, a month", money(a.employer, a.currency)]];
  if (/[1-9]/.test(a.allowance)) rows.push(["Paid to you, a month", money(a.allowance, a.currency)]);
  return rows;
}
/** The same for the desk, where "you" would be wrong. */
export function deskAmountRows(a: { currency: string; employee: string; employer: string; allowance: string }): Array<[string, string]> {
  return amountRows(a).map(([label, value]) => [label.replace("You pay", "Employee pays").replace("Paid to you", "Paid to the employee"), value]);
}

export type CoverGroup = "waiting" | "current" | "coming" | "past";
/** `today` is the server's. A declined kind is history: it says no, it covers nothing. */
export function coverGroup(c: Pick<HrBenefitChoiceDetail, "status" | "choice" | "startsOn" | "endsOn">, today: string): CoverGroup {
  if (c.status === "SUBMITTED") return "waiting";
  if (c.status !== "APPROVED" || c.choice !== "ENROL" || (c.endsOn !== null && c.endsOn < today)) return "past";
  return c.startsOn > today ? "coming" : "current";
}
export function choiceTitle(c: Pick<HrBenefitChoiceDetail, "choice" | "plan" | "slot" | "kind">): string {
  if (c.choice === "ENROL") return c.plan ?? "Plan";
  const kind = (HR_BENEFIT_KIND_LABELS as Record<string, string | undefined>)[c.slot];
  return `Declined: ${(kind ?? "this plan").toLowerCase()}`;
}
/** What happens next, under a choice. */
export function choiceNext(c: Pick<HrBenefitChoiceDetail, "status" | "choice" | "startsOn" | "endsOn">): string {
  if (c.status === "SUBMITTED") return `HR has to approve it. Cover would start on ${longDay(c.startsOn)}.`;
  if (c.status === "REPLACED") return "A later choice or HR cancelled it before it started.";
  if (c.status === "WITHDRAWN") return "It was taken back before a decision.";
  if (c.status === "REJECTED") return "Nothing changed for you.";
  if (c.choice === "DECLINE") return `From ${longDay(c.startsOn)}.`;
  return c.endsOn ? `${longDay(c.startsOn)} to ${longDay(c.endsOn)}` : `From ${longDay(c.startsOn)}`;
}
export const editableNominees = (c: Pick<HrBenefitChoiceDetail, "choice" | "status" | "endsOn">, today: string) =>
  c.choice === "ENROL" && (c.status === "SUBMITTED" || c.status === "APPROVED") && (c.endsOn === null || c.endsOn >= today);

/* ---------- Choosing ---------- */

export const occasionKey = (o: HrBenefitOccasion): string => [o.kind, o.kind === "YEARLY" ? o.windowId : "", o.kind === "LIFE_EVENT" ? o.eventId : ""].join(":");

export interface SlotGroup {
  slot: string;
  title: string;
  offers: Array<{ offer: HrBenefitOffer; plan: HrBenefitPlanInfo }>;
}
/** What can be decided in one occasion: one group for a kind of which a person has one plan, one per other plan. */
export function slotGroups(occasion: HrBenefitOccasionView, plans: readonly HrBenefitPlanInfo[]): SlotGroup[] {
  const groups = new Map<string, SlotGroup>();
  for (const offer of occasion.offers) {
    const plan = plans.find((p) => p.id === offer.planId);
    if (!plan) continue;
    const title = HR_BENEFIT_ONE_PLAN_KINDS.includes(plan.kind) ? HR_BENEFIT_KIND_LABELS[plan.kind] : plan.name;
    const group = groups.get(plan.slot) ?? { slot: plan.slot, title, offers: [] };
    group.offers.push({ offer, plan });
    groups.set(plan.slot, group);
  }
  return [...groups.values()];
}

export interface ChoiceDraft {
  occasion: string;
  slot: string;
  /** "" means decline. */
  planId: string;
  level: HrBenefitLevel | "";
  memberIds: string[];
  nominees: HrBenefitNomineeInput[];
}
export type ChoiceStep = "plan" | "people" | "nominees" | "check";
export const STEP_LABELS: Record<ChoiceStep, string> = { plan: "Plan", people: "Who is covered", nominees: "Nominees", check: "Check and send" };

export function stepsFor(draft: ChoiceDraft, plan: HrBenefitPlanInfo | undefined, offer: HrBenefitOffer | undefined): ChoiceStep[] {
  if (!draft.planId || !plan) return ["plan", "check"];
  const wide = offer?.costs.some((c) => c.level !== "SELF") ?? false;
  return ["plan", ...(wide ? (["people"] as const) : []), ...(plan.needsNominees ? (["nominees"] as const) : []), "check"];
}
/** Only a level that has a cost on the first day can be chosen. */
export const offeredLevels = (offer: HrBenefitOffer): HrBenefitLevel[] => hrBenefitLevels.filter((l) => offer.costs.some((c) => c.level === l));
/** What the person pays at the cheapest level on offer, said next to the plan before a level is chosen. */
export function lowestCost(offer: HrBenefitOffer): string {
  const costs = offeredLevels(offer).map((level) => offer.costs.find((c) => c.level === level)!);
  const least = costs.reduce<(typeof costs)[number] | null>((best, c) => (best === null || Number(c.employee) < Number(best.employee) ? c : best), null);
  if (!least) return "";
  return `You pay ${costs.length > 1 ? "from " : ""}${money(least.employee, least.currency)} a month`;
}

/** Whom a level may name, of the people the person has listed. */
export function choosableMembers(plan: Pick<HrBenefitPlanInfo, "relations">, level: HrBenefitLevel | "", family: readonly HrBenefitMemberView[]): HrBenefitMemberView[] {
  if (level === "" || level === "SELF") return [];
  return family.filter((m) => plan.relations.includes(m.relation) && (level !== "SELF_PARTNER" || m.relation === "PARTNER") && (level !== "SELF_CHILDREN" || m.relation === "CHILD"));
}
export function peopleProblem(plan: HrBenefitPlanInfo, level: HrBenefitLevel | "", memberIds: readonly string[], family: readonly HrBenefitMemberView[]): string | null {
  if (level === "") return "Choose who it covers.";
  return hrBenefitCoverProblem(plan, level, family.filter((m) => memberIds.includes(m.id)).map((m) => m.relation));
}

/** What a choice of this slot cancels once it counts: approved choices that have not started. Said before sending. */
export const laterFor = (occasion: Pick<HrBenefitOccasionView, "later">, slot: string): HrBenefitLaterChoice[] => occasion.later.filter((l) => l.slot === slot);
/** "March 2026" of "2026-03". */
export const monthName = (month: string): string => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
/** The choice a new one of the same slot takes the place of. */
export const waitingFor = (choices: readonly HrBenefitChoiceDetail[], slot: string) => choices.find((c) => c.slot === slot && c.status === "SUBMITTED");
/** What the form starts with: the waiting choice, else what the person has of this plan. */
export function startFrom(choices: readonly HrBenefitChoiceDetail[], slot: string, planId: string, family: readonly HrBenefitMemberView[]): Pick<ChoiceDraft, "level" | "memberIds" | "nominees"> {
  const before = choices.find((c) => c.slot === slot && c.planId === planId && (c.status === "SUBMITTED" || c.status === "APPROVED"));
  if (!before) return { level: "", memberIds: [], nominees: [] };
  const listed = new Set(family.map((m) => m.id));
  return { level: before.level ?? "", memberIds: before.covered.map((m) => m.id).filter((id) => listed.has(id)), nominees: before.nominees };
}

export function choiceInput(draft: ChoiceDraft, occasion: HrBenefitOccasion, costId: string | undefined, plan: HrBenefitPlanInfo | undefined, choices: readonly HrBenefitChoiceDetail[]): HrBenefitChoiceInput {
  const waiting = waitingFor(choices, draft.slot);
  const replaces = waiting ? { id: waiting.id, version: waiting.version } : null;
  if (!draft.planId) return { choice: "DECLINE", occasion, slot: draft.slot, replaces };
  const level = draft.level || "SELF";
  return { choice: "ENROL", occasion, planId: draft.planId, level, costId: costId ?? "", memberIds: level === "SELF" ? [] : draft.memberIds, nominees: plan?.needsNominees ? draft.nominees : [], replaces };
}

/* ---------- Nominees ---------- */

export const EMPTY_NOMINEE: HrBenefitNomineeInput = { name: "", relation: "PARTNER", bornOn: "", share: "", guardian: "" };
const SHARE = /^\d{1,3}(?:\.\d{1,2})?$/;
const percent = (units: number) => (units % 100 === 0 ? String(units / 100) : (units / 100).toFixed(2));
/** The running total while typing. A share that is not a number yet counts as nothing. */
export function shareTotal(shares: readonly string[]): { complete: boolean; text: string } {
  const units = shares.reduce((sum, s) => sum + (SHARE.test(s.trim()) ? hrBenefitShareUnits(s.trim()) : 0), 0);
  if (units === 10_000) return { complete: true, text: "The shares add up to 100%." };
  const rest = units < 10_000 ? `${percent(10_000 - units)}% left to give` : `${percent(units - 10_000)}% too much`;
  return { complete: false, text: `${percent(units)}% of 100%: ${rest}.` };
}
/** Under 18 on the server's day: a guardian is asked for. */
export function isMinor(bornOn: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bornOn)) return false;
  const adultOn = `${String(Number(bornOn.slice(0, 4)) + 18).padStart(4, "0")}${bornOn.slice(4)}`;
  return adultOn > today;
}
