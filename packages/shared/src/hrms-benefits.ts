/**
 * WHAT: benefits (docs/superpowers/plans/2026-12-28-benefits.md), served under /api/hr/benefits: the plans a company offers, who may
 * choose them and when, what people chose, whom they cover, and the monthly file for the insurer.
 *
 * MONEY is a decimal string per month ("1250.00"), never a number. What the employee pays, what the company pays and an allowance are
 * three amounts that are never added up. Nothing here says how any of them is taxed.
 *
 * NO MEDICAL DETAILS: no request has a free text about a person. A life event is a kind and a day, a rejection a fixed reason.
 */
import { z } from "zod";
import { hrDay, hrOptionalPlainText, hrPlainText, hrSeenVersion, hrWholeNumber, type HrAudienceChoice } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import { hrCurrencyDigits } from "./hrms-expenses.js";
import type { EmploymentTypeKey } from "./hrms.js";
import { MONTH_PATTERN } from "./days.js";

const id = z.string().min(1).max(191);
const ids = (max: number) => z.array(id).max(max, `Choose ${max} or fewer.`).refine((all) => new Set(all).size === all.length, "Choose each one once.");

/* ---------- Plans ---------- */

export const hrBenefitKinds = ["HEALTH", "ACCIDENT", "LIFE", "RETIREMENT", "ALLOWANCE", "WELLNESS"] as const;
export type HrBenefitKind = (typeof hrBenefitKinds)[number];
export const HR_BENEFIT_KIND_LABELS: Record<HrBenefitKind, string> = { HEALTH: "Health cover", ACCIDENT: "Accident cover", LIFE: "Life cover", RETIREMENT: "Retirement savings", ALLOWANCE: "Allowance", WELLNESS: "Wellness" };
/** A person has one plan of these at a time; of the others, any number. */
export const HR_BENEFIT_ONE_PLAN_KINDS: readonly HrBenefitKind[] = ["HEALTH", "ACCIDENT", "LIFE", "RETIREMENT"];
/** Only these may pay an allowance to the employee. */
export const HR_BENEFIT_ALLOWANCE_KINDS: readonly HrBenefitKind[] = ["ALLOWANCE", "WELLNESS"];

export const hrBenefitLevels = ["SELF", "SELF_PARTNER", "SELF_CHILDREN", "FAMILY"] as const;
export type HrBenefitLevel = (typeof hrBenefitLevels)[number];
export const HR_BENEFIT_LEVEL_LABELS: Record<HrBenefitLevel, string> = { SELF: "Only me", SELF_PARTNER: "Me and my partner", SELF_CHILDREN: "Me and my children", FAMILY: "My family" };

export const hrBenefitRelations = ["PARTNER", "CHILD", "PARENT", "PARENT_IN_LAW"] as const;
export type HrBenefitRelation = (typeof hrBenefitRelations)[number];
export const HR_BENEFIT_RELATION_LABELS: Record<HrBenefitRelation, string> = { PARTNER: "Partner", CHILD: "Child", PARENT: "Parent", PARENT_IN_LAW: "Parent-in-law" };

const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];
/** An empty list means everybody; every list that is not empty must fit. A department includes the ones under it. */
export const hrBenefitRulesSchema = hrStrictObject({
  departmentIds: ids(100),
  siteIds: ids(100),
  gradeIds: ids(100),
  employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(4).refine((all) => new Set(all).size === all.length, "Choose each one once."),
  /** Full months since the start date, on the first day of cover. */
  minServiceMonths: hrWholeNumber(0, 120)
});
export type HrBenefitRules = z.infer<typeof hrBenefitRulesSchema>;

const link = z
  .string("Paste a web address.")
  .trim()
  .max(500, "Use 500 characters or fewer.")
  .refine((text) => text === "" || /^https:\/\/[^\s]+$/i.test(text), "Paste a full web address that starts with https://.");
export const hrBenefitPlanSchema = hrStrictObject({
  kind: z.enum(hrBenefitKinds, "Choose a kind."),
  name: hrPlainText("Name the plan.", 120),
  insurer: hrOptionalPlainText(120),
  policyNumber: hrOptionalPlainText(80),
  summary: hrOptionalPlainText(4000),
  /** How to claim. */
  claimHelp: hrOptionalPlainText(4000),
  claimLink: link,
  claimPhone: hrOptionalPlainText(40),
  levels: z.array(z.enum(hrBenefitLevels)).min(1, "Choose who it can cover.").max(hrBenefitLevels.length).refine((all) => new Set(all).size === all.length, "Choose each one once."),
  /** Whom "My family" may name. */
  relations: z.array(z.enum(hrBenefitRelations)).max(hrBenefitRelations.length).refine((all) => new Set(all).size === all.length, "Choose each one once."),
  /** Family members on one cover, without the employee. */
  maxCovered: hrWholeNumber(0, 12),
  needsNominees: z.boolean(),
  rules: hrBenefitRulesSchema
}).superRefine((p, ctx) => {
  const say = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const wide = p.levels.some((l) => l !== "SELF");
  if (wide && p.maxCovered === 0) say("maxCovered", "Say how many family members it can cover.");
  if (!wide && (p.maxCovered > 0 || p.relations.length > 0)) say("levels", "Choose a level for the family, or leave the family out.");
  if (p.levels.includes("SELF_PARTNER") && !p.relations.includes("PARTNER")) say("relations", "Add the partner, or leave that level out.");
  if (p.levels.includes("SELF_CHILDREN") && !p.relations.includes("CHILD")) say("relations", "Add children, or leave that level out.");
  if (p.levels.includes("FAMILY") && p.relations.length === 0) say("relations", "Choose whom it can cover.");
});
export type HrBenefitPlanInput = z.infer<typeof hrBenefitPlanSchema>;
export const hrBenefitPlanSaveSchema = hrStrictObject({ version: hrSeenVersion, plan: hrBenefitPlanSchema });
export const hrBenefitArchiveSchema = hrStrictObject({ version: hrSeenVersion, archived: z.boolean() });

/** The slot a plan fills: its kind, or itself. */
export const hrBenefitSlot = (kind: HrBenefitKind, planId: string): string => (HR_BENEFIT_ONE_PLAN_KINDS.includes(kind) ? kind : `plan:${planId}`);

/* ---------- Costs ---------- */

const currency = z.string().regex(/^[A-Z]{3}$/, "Choose a currency.");
const amount = z.string("Enter an amount, for example 1250.50.").trim().regex(/^\d{1,9}(?:\.\d{1,3})?$/, "Enter an amount, for example 1250.50.");
export const hrBenefitCostSchema = hrStrictObject({
  version: hrSeenVersion,
  level: z.enum(hrBenefitLevels, "Choose a level."),
  validFrom: hrDay,
  /** Per month, taken from the employee's pay. */
  employee: amount,
  /** Per month, paid by the company. */
  employer: amount,
  /** Per month, paid to the employee. */
  allowance: amount
});
export type HrBenefitCostInput = z.infer<typeof hrBenefitCostSchema>;
export const hrBenefitCostRemoveSchema = hrStrictObject({ version: hrSeenVersion, costId: id });
/** False when an amount has more decimals than its currency. */
export const hrBenefitAmountFits = (text: string, code: string): boolean => (text.split(".")[1]?.length ?? 0) <= hrCurrencyDigits(code);

export interface HrBenefitAmounts {
  currency: string;
  employee: string;
  employer: string;
  allowance: string;
}
export interface HrBenefitCostView extends HrBenefitAmounts {
  id: string;
  level: HrBenefitLevel;
  validFrom: string;
  /** It has not started, so it can still be removed. */
  removable: boolean;
}
/** The row in force on a day: the latest that has started. Days are "YYYY-MM-DD". */
export function hrBenefitCostOn<C extends { level: HrBenefitLevel; validFrom: string }>(costs: readonly C[], level: HrBenefitLevel, day: string): C | null {
  return costs.filter((c) => c.level === level && c.validFrom <= day).reduce<C | null>((best, c) => (best === null || c.validFrom > best.validFrom ? c : best), null);
}

/* ---------- When ---------- */

export const hrBenefitWindowSchema = hrStrictObject({
  name: hrPlainText("Name the window.", 120),
  opensOn: hrDay,
  /** The last day. */
  closesOn: hrDay,
  /** The day cover starts. */
  coverFrom: hrDay
})
  .refine((w) => w.closesOn >= w.opensOn, { path: ["closesOn"], message: "The last day can't be before the first." })
  .refine((w) => w.coverFrom > w.closesOn, { path: ["coverFrom"], message: "Cover has to start after the last day of the window." });
export type HrBenefitWindowInput = z.infer<typeof hrBenefitWindowSchema>;
export const hrBenefitWindowSaveSchema = hrStrictObject({ version: hrSeenVersion, window: hrBenefitWindowSchema });
export type HrBenefitWindowState = "PLANNED" | "OPEN" | "CLOSED" | "CANCELLED";
export interface HrBenefitWindowView extends HrBenefitWindowInput {
  id: string;
  version: number;
  state: HrBenefitWindowState;
}
export function hrBenefitWindowState(w: { opensOn: string; closesOn: string; cancelled: boolean }, today: string): HrBenefitWindowState {
  if (w.cancelled) return "CANCELLED";
  if (today < w.opensOn) return "PLANNED";
  return today <= w.closesOn ? "OPEN" : "CLOSED";
}

export const hrBenefitEventKinds = ["MARRIAGE", "BIRTH", "ADOPTION", "PARTNERSHIP_ENDED", "DEATH_IN_FAMILY"] as const;
export type HrBenefitEventKind = (typeof hrBenefitEventKinds)[number];
export const HR_BENEFIT_EVENT_LABELS: Record<HrBenefitEventKind, string> = { MARRIAGE: "Marriage or partnership", BIRTH: "Birth of a child", ADOPTION: "Adoption of a child", PARTNERSHIP_ENDED: "End of a marriage or partnership", DEATH_IN_FAMILY: "Death in the family" };
export const hrBenefitEventSchema = hrStrictObject({ kind: z.enum(hrBenefitEventKinds, "Choose what happened."), happenedOn: hrDay });
export type HrBenefitEventInput = z.infer<typeof hrBenefitEventSchema>;

/* ---------- Family and nominees ---------- */

export const HR_BENEFIT_FAMILY_MAX = 15;
export const HR_BENEFIT_PRIVACY_NOTE = "Only you and the people who run benefits can see this.";
export const hrBenefitMemberSchema = hrStrictObject({ name: hrPlainText("Enter a name.", 120), relation: z.enum(hrBenefitRelations, "Choose a relation."), bornOn: hrDay });
export type HrBenefitMemberInput = z.infer<typeof hrBenefitMemberSchema>;
export const hrBenefitMemberSaveSchema = hrStrictObject({ version: hrSeenVersion, member: hrBenefitMemberSchema });
export interface HrBenefitMemberView extends HrBenefitMemberInput {
  id: string;
  version: number;
  /** On a cover that runs, will start or waits for approval: they can't be removed, and their relation can't change. */
  covered: boolean;
  /** A new name and a new birth date together, sent while they are on an approved cover: HR has to agree first. The old ones count until then. */
  waiting: HrBenefitMemberInput | null;
}

export const hrBenefitNomineeRelations = ["PARTNER", "CHILD", "PARENT", "SIBLING", "OTHER"] as const;
export type HrBenefitNomineeRelation = (typeof hrBenefitNomineeRelations)[number];
export const HR_BENEFIT_NOMINEE_RELATION_LABELS: Record<HrBenefitNomineeRelation, string> = { PARTNER: "Partner", CHILD: "Child", PARENT: "Parent", SIBLING: "Brother or sister", OTHER: "Somebody else" };
const SHARE = /^\d{1,3}(?:\.\d{1,2})?$/;
/** "33.34" -> 3334: hundredths of a percent, whole numbers only. */
export function hrBenefitShareUnits(share: string): number {
  const [whole, part = ""] = share.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}
const FULL_SHARE = 10_000;
export const hrBenefitNomineeSchema = hrStrictObject({
  name: hrPlainText("Enter a name.", 120),
  relation: z.enum(hrBenefitNomineeRelations, "Choose a relation."),
  bornOn: hrDay,
  /** Percent, at most two decimals. */
  share: z.string("Enter a share.").trim().regex(SHARE, "Enter a share, for example 33.34.").refine((s) => !SHARE.test(s) || (hrBenefitShareUnits(s) > 0 && hrBenefitShareUnits(s) <= FULL_SHARE), "Enter a share between 0.01 and 100."),
  /** Who receives it for somebody under 18; else empty. */
  guardian: hrOptionalPlainText(120)
});
export type HrBenefitNomineeInput = z.infer<typeof hrBenefitNomineeSchema>;
export const hrBenefitNomineesSchema = z
  .array(hrBenefitNomineeSchema)
  .max(10, "Name 10 people or fewer.")
  .refine((all) => all.length === 0 || all.reduce((sum, n) => sum + (SHARE.test(n.share) ? hrBenefitShareUnits(n.share) : 0), 0) === FULL_SHARE, "The shares must add up to exactly 100%.");
export const hrBenefitNomineesSaveSchema = hrStrictObject({ version: hrSeenVersion, nominees: hrBenefitNomineesSchema });

/** Why these people do not fit the level, or null. */
export function hrBenefitCoverProblem(plan: Pick<HrBenefitPlanInput, "levels" | "relations" | "maxCovered">, level: HrBenefitLevel, relations: readonly HrBenefitRelation[]): string | null {
  if (!plan.levels.includes(level)) return "This plan does not offer that level.";
  if (relations.length > plan.maxCovered) return `This plan covers ${plan.maxCovered} family members at most.`;
  if (relations.some((r) => !plan.relations.includes(r))) return "This plan does not cover everybody you chose.";
  if (relations.filter((r) => r === "PARTNER").length > 1) return "Choose one partner.";
  const fits: Record<HrBenefitLevel, boolean> = {
    SELF: relations.length === 0,
    SELF_PARTNER: relations.length === 1 && relations[0] === "PARTNER",
    SELF_CHILDREN: relations.length > 0 && relations.every((r) => r === "CHILD"),
    FAMILY: relations.length > 0
  };
  return fits[level] ? null : "The people you chose do not fit this level.";
}

/* ---------- Choosing ---------- */

export const hrBenefitOccasionSchema = z.discriminatedUnion("kind", [
  hrStrictObject({ kind: z.literal("YEARLY"), windowId: id }),
  hrStrictObject({ kind: z.literal("NEW_JOINER") }),
  hrStrictObject({ kind: z.literal("LIFE_EVENT"), eventId: id })
]);
export type HrBenefitOccasion = z.infer<typeof hrBenefitOccasionSchema>;
export type HrBenefitOccasionKind = HrBenefitOccasion["kind"];
export const HR_BENEFIT_OCCASION_LABELS: Record<HrBenefitOccasionKind, string> = { YEARLY: "Yearly window", NEW_JOINER: "New joiner", LIFE_EVENT: "Life event" };

/** The waiting choice this one takes the place of, as the person saw it. */
const replaces = hrStrictObject({ id, version: hrSeenVersion }).nullable();
export const hrBenefitChoiceSchema = z.discriminatedUnion("choice", [
  hrStrictObject({
    choice: z.literal("ENROL"),
    occasion: hrBenefitOccasionSchema,
    planId: id,
    level: z.enum(hrBenefitLevels, "Choose a level."),
    /** The cost the person saw. Another one in force by now is refused, never taken silently. */
    costId: id,
    memberIds: ids(12),
    nominees: hrBenefitNomineesSchema,
    replaces
  }),
  hrStrictObject({ choice: z.literal("DECLINE"), occasion: hrBenefitOccasionSchema, slot: z.string().min(1).max(191), replaces })
]);
export type HrBenefitChoiceInput = z.infer<typeof hrBenefitChoiceSchema>;

export const hrBenefitStatuses = ["SUBMITTED", "APPROVED", "REJECTED", "WITHDRAWN", "REPLACED"] as const;
export type HrBenefitStatus = (typeof hrBenefitStatuses)[number];
export const HR_BENEFIT_STATUS_LABELS: Record<HrBenefitStatus, string> = { SUBMITTED: "Waiting for approval", APPROVED: "Approved", REJECTED: "Not approved", WITHDRAWN: "Taken back", REPLACED: "Cancelled before it started" };
export const hrBenefitRejectReasons = ["NOT_ELIGIBLE", "DETAILS_WRONG", "PROOF_MISSING", "PLAN_FULL", "OVERTAKEN"] as const;
export type HrBenefitRejectReason = (typeof hrBenefitRejectReasons)[number];
export const HR_BENEFIT_REJECT_LABELS: Record<HrBenefitRejectReason, string> = { NOT_ELIGIBLE: "The plan is not open to them", DETAILS_WRONG: "The details of somebody are wrong", PROOF_MISSING: "HR needs to see a proof first", PLAN_FULL: "The plan takes nobody new", OVERTAKEN: "Another cover of this kind has counted since. Choose again" };
export const hrBenefitDecisionSchema = z.discriminatedUnion("decision", [
  hrStrictObject({ decision: z.literal("APPROVE"), version: hrSeenVersion }),
  hrStrictObject({ decision: z.literal("REJECT"), version: hrSeenVersion, reason: z.enum(hrBenefitRejectReasons, "Choose a reason.") })
]);
export const hrBenefitEndSchema = hrStrictObject({ version: hrSeenVersion, endsOn: hrDay });
export const hrBenefitMemberDecisionSchema = hrStrictObject({
  memberId: id,
  /** The version of the family member that was seen. */
  memberVersion: hrSeenVersion,
  decision: z.enum(["APPROVE", "REJECT"])
});
/** The last working day that was seen on the list. */
export const hrBenefitLeaverSchema = hrStrictObject({ lastWorkingDay: hrDay });
/** Empty takes the number away. */
export const hrBenefitCardSchema = hrStrictObject({ version: hrSeenVersion, memberNumber: hrOptionalPlainText(60) });
export const HR_BENEFIT_PAGE_SIZE = 50;
export const hrBenefitChoicesQuerySchema = hrStrictObject({
  status: z.enum(hrBenefitStatuses).optional(),
  planId: id.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page.").optional()
});

export interface HrBenefitPersonOnCover extends HrBenefitMemberInput {
  id: string;
  version: number;
  /** What HR has to agree to. */
  waiting: HrBenefitMemberInput | null;
}
/** Why a cover ends: another choice took its place, HR ended it, or the person left. */
export type HrBenefitEndReason = "CHANGED" | "ENDED" | "LEFT";
export const HR_BENEFIT_END_LABELS: Record<HrBenefitEndReason, string> = { CHANGED: "Another choice took its place", ENDED: "Ended by HR", LEFT: "Last working day" };
/** One choice, without its people: what a list shows. */
export interface HrBenefitChoiceRow {
  id: string;
  version: number;
  choice: "ENROL" | "DECLINE";
  slot: string;
  status: HrBenefitStatus;
  planId: string | null;
  plan: string | null;
  kind: HrBenefitKind | null;
  level: HrBenefitLevel | null;
  occasion: HrBenefitOccasionKind;
  startsOn: string;
  /** The last day of cover, a last working day included. */
  endsOn: string | null;
  endReason: HrBenefitEndReason | null;
  /** It was sent in a yearly window that HR cancelled since. It is decided like any other. */
  windowCancelled: boolean;
  sentAt: string;
}
export interface HrBenefitChoiceDetail extends HrBenefitChoiceRow {
  /** Frozen when it was sent; null when declined. */
  amounts: HrBenefitAmounts | null;
  covered: HrBenefitPersonOnCover[];
  nominees: HrBenefitNomineeInput[];
  memberNumber: string | null;
  card: { id: string; name: string } | null;
  rejectReason: HrBenefitRejectReason | null;
}
export interface HrBenefitDeskRow extends HrBenefitChoiceRow {
  person: { id: string; name: string };
  /** The reader's own choice: somebody else decides it. */
  own: boolean;
}
export interface HrBenefitDeskList {
  rows: HrBenefitDeskRow[];
  total: number;
  page: number;
  /** Waiting for a decision, in all. */
  waiting: number;
}
export interface HrBenefitDeskDetail extends HrBenefitChoiceDetail {
  person: { id: string; name: string };
  /** The life event it is about. */
  event: HrBenefitEventInput | null;
  /** Checked now, against the first day of cover; null: they may have it. */
  problem: string | null;
  /** Payroll months ("YYYY-MM") that were locked before this choice was approved, or are locked now while it waits. They don't change by themselves. */
  lockedMonths: string[];
  /** The server's day ("YYYY-MM-DD"): the earliest last day HR can set. */
  today: string;
  /** The reader's own choice: somebody else decides it. */
  own: boolean;
  can: { decide: boolean; undoEnd: boolean };
}

export type HrBenefitAttentionReason = "NO_LAST_DAY" | "LEFT_EARLIER" | "FAMILY_CHANGE";
export const HR_BENEFIT_ATTENTION_LABELS: Record<HrBenefitAttentionReason, string> = {
  NO_LAST_DAY: "The account is closed and has no last working day. Cover goes on until HR ends it.",
  LEFT_EARLIER: "Left some time ago. Check the last working day, then confirm it: cover ends, and a choice that waits is taken back.",
  FAMILY_CHANGE: "A covered family member has a new name and a new birth date. Open the choice to decide."
};
/** Somebody whose benefits HR has to look at. */
export interface HrBenefitAttentionRow {
  person: { id: string; name: string };
  reason: HrBenefitAttentionReason;
  lastWorkingDay: string | null;
  covers: HrBenefitChoiceRow[];
}
export interface HrBenefitAttention {
  rows: HrBenefitAttentionRow[];
  /** `rows` has the first HR_BENEFIT_ATTENTION_MAX. */
  total: number;
}
export const HR_BENEFIT_ATTENTION_MAX = 200;

/* ---------- What the person sees ---------- */

export interface HrBenefitFileView {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
}
export interface HrBenefitPlanInfo {
  id: string;
  kind: HrBenefitKind;
  slot: string;
  name: string;
  insurer: string;
  policyNumber: string;
  summary: string;
  claimHelp: string;
  claimLink: string;
  claimPhone: string;
  levels: HrBenefitLevel[];
  relations: HrBenefitRelation[];
  maxCovered: number;
  needsNominees: boolean;
  files: HrBenefitFileView[];
}
export interface HrBenefitOffer {
  planId: string;
  /** The day cover would start. */
  startsOn: string;
  costs: Array<HrBenefitAmounts & { id: string; level: HrBenefitLevel }>;
}
export interface HrBenefitOccasionView {
  occasion: HrBenefitOccasion;
  title: string;
  closesOn: string;
  offers: HrBenefitOffer[];
  /** The first day without cover for somebody who declines: the first of a month, so cover runs to the end of the one before. */
  declineFrom: string;
  /** Approved choices that start later. One of the same slot is cancelled when a choice for this occasion counts. */
  later: HrBenefitLaterChoice[];
}
export interface HrBenefitLaterChoice {
  id: string;
  slot: string;
  choice: "ENROL" | "DECLINE";
  /** null when declined. */
  plan: string | null;
  startsOn: string;
}
export interface HrBenefitEventView extends HrBenefitEventInput {
  id: string;
  /** The last day to choose. */
  closesOn: string;
}
export interface HrMyBenefits {
  today: string;
  occasions: HrBenefitOccasionView[];
  /** Every plan an offer or a choice below names. */
  plans: HrBenefitPlanInfo[];
  /** Newest first. */
  choices: HrBenefitChoiceDetail[];
  family: HrBenefitMemberView[];
  event: HrBenefitEventView | null;
}

/* ---------- The desk ---------- */

export interface HrBenefitPlanRow {
  id: string;
  version: number;
  kind: HrBenefitKind;
  name: string;
  insurer: string;
  archived: boolean;
  covered: number;
  waiting: number;
}
export interface HrBenefitPlanView extends HrBenefitPlanInput {
  id: string;
  version: number;
  archived: boolean;
  costs: HrBenefitCostView[];
  files: HrBenefitFileView[];
}
export interface HrBenefitPlans {
  plans: HrBenefitPlanRow[];
  options: { departments: HrAudienceChoice[]; sites: HrAudienceChoice[]; grades: HrAudienceChoice[] };
  currency: string;
}

/* ---------- The insurer file ---------- */

export const hrBenefitMonth = z.string("Choose a month.").regex(MONTH_PATTERN, "Choose a month.");
export const hrBenefitMonthSchema = hrStrictObject({ month: hrBenefitMonth });
export type HrBenefitLineChange = "ADDED" | "CHANGED" | "REMOVED";
export const HR_BENEFIT_CHANGE_LABELS: Record<HrBenefitLineChange, string> = { ADDED: "Added", CHANGED: "Changed", REMOVED: "Removed" };
export const HR_BENEFIT_INSURER_HEADS = ["Change", "Employee", "Covered person", "Relation", "Birth date", "Level", "Member number", "Cover from", "Cover to"] as const;
export interface HrBenefitInsurerFileView {
  id: string;
  month: string;
  added: number;
  changed: number;
  removed: number;
  /** Lines emptied because the person was erased. */
  erased: number;
  closedAt: string;
  closedBy: string;
}
export interface HrBenefitInsurerPreview {
  month: string;
  /** Cells in the order of HR_BENEFIT_INSURER_HEADS. */
  lines: string[][];
}

/* ---------- Settings ---------- */

export const hrBenefitSettingsSchema = hrStrictObject({
  version: hrSeenVersion,
  /** Days from the start date on in which a new joiner may choose. */
  newJoinerDays: hrWholeNumber(1, 180),
  /** Days after a life event in which somebody may choose. */
  lifeEventDays: hrWholeNumber(1, 180),
  /** Of new costs. */
  currency,
  /** Tell everybody who may choose when a yearly window opens. */
  tellWindowOpens: z.boolean()
});
export type HrBenefitSettings = z.infer<typeof hrBenefitSettingsSchema>;
export const HR_DEFAULT_BENEFIT_SETTINGS: HrBenefitSettings = { version: 0, newJoinerDays: 30, lifeEventDays: 30, currency: "INR", tellWindowOpens: true };
export const HR_BENEFIT_NO_MEDICAL_NOTE = "Don't store medical details here. The insurer deals with them.";

/* ---------- For payroll ---------- */

/** One cover in a month. The three amounts stay apart; how they are taxed is for payroll to decide. */
export interface HrBenefitPayrollLine extends HrBenefitAmounts {
  enrolmentId: string;
  planId: string;
  plan: string;
  kind: HrBenefitKind;
}
export const HR_PAYROLL_BENEFIT_HEADS = ["Benefits currency", "Benefit deductions", "Company share of benefits", "Benefit allowances"] as const;
