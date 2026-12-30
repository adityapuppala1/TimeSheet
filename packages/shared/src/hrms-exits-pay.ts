/**
 * HRMS programme phase 8: clearance, final settlement dates, handover, exit numbers and themes (module `offboarding`), and pay records
 * (module `pay`, Enterprise). Served under /api/hr/exits/* and /api/hr/pay/*.
 * Plan: docs/superpowers/plans/2026-12-26-hrms-exits-pay.md.
 *
 * Pay is typed by a person, stored encrypted and only added up. There is no tax, PF, ESI or payslip here. An amount is a whole yearly
 * amount in its currency, as in an offer; a share is in hundredths of a percent, a whole number too.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";
import type { HrExitFnfStatus, HrExitStatus } from "./hrms-offboarding.js";
import { HR_MIN_BASIC_PERCENT_DEFAULT, hrOfferPaySchema, hrPayCurrencies, hrPayTotal, type HrOfferPay, type HrPayCurrency } from "./hrms-interviews-offers.js";

const id = z.string().min(1).max(191);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const nameKey = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
/** The row version the caller saw. Another one is 409, nothing is written. */
const seen = z.number().int().min(1);
/** As `seen`, with 0 for something that has no row yet. */
const seenOrNew = z.number().int().min(0);
const wholeBetween = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);

/* ==================== EXITS ==================== */

/* ---------- Clearance ---------- */

/** Four of the exit checklist's owner roles. The person's tasks of that role are shown in their area. */
export const hrClearanceAreas = ["MANAGER", "IT", "FINANCE", "ADMIN"] as const;
export type HrClearanceArea = (typeof hrClearanceAreas)[number];
export const HR_CLEARANCE_AREA_LABELS: Record<HrClearanceArea, string> = { MANAGER: "Manager", IT: "IT", FINANCE: "Finance", ADMIN: "Admin" };

/** What the system looks up by itself. Each belongs to one area. */
export const hrClearanceChecks = ["HANDOVER", "ASSETS", "EXPENSES"] as const;
export type HrClearanceCheck = (typeof hrClearanceChecks)[number];
export const HR_CLEARANCE_CHECK_LABELS: Record<HrClearanceCheck, string> = { HANDOVER: "Work handed over", ASSETS: "Equipment returned", EXPENSES: "Expenses settled" };

/** WITH_NOTE: signed off although something was still open. The note says why. */
export const hrClearanceStates = ["OPEN", "CLEARED", "WITH_NOTE"] as const;
export type HrClearanceState = (typeof hrClearanceStates)[number];
export const HR_CLEARANCE_STATE_LABELS: Record<HrClearanceState, string> = { OPEN: "Open", CLEARED: "Cleared", WITH_NOTE: "Cleared with a note" };

/** `note` is needed (422 HR_CLEARANCE_NOTE) when something is still open, and when HR signs for the area's own people. */
export const hrClearanceClearSchema = z.strictObject({ seen, note: optional(500) });
export type HrClearanceClearInput = z.infer<typeof hrClearanceClearSchema>;
export const hrClearanceReopenSchema = z.strictObject({ seen, note: required("Say why it is open again.", 500) });
export type HrClearanceReopenInput = z.infer<typeof hrClearanceReopenSchema>;
/** The body of an action that needs nothing but the version. */
export const hrExitSeenSchema = z.strictObject({ seen });

/** One thing of an area: open in `items`, finished in `done`. */
export interface HrClearanceItem {
  kind: HrClearanceCheck | "TASK";
  id: string;
  /** "Laptop AST-00171", "EXP-0042", "Remove system access". */
  label: string;
  /** "Dell Latitude 5450", "INR 4,200.00, approved, not paid", "Due 21 December". */
  detail: string;
  /** null when this reader cannot open it. */
  link: string | null;
}
export interface HrClearanceAreaView {
  area: HrClearanceArea;
  seen: number;
  state: HrClearanceState;
  /** The manager, or the people named in the settings. Empty: HR does it. */
  owners: HrOrgPerson[];
  items: HrClearanceItem[];
  /** The finished ones: tasks done, equipment returned, claims paid, work handed over. */
  done: HrClearanceItem[];
  clearedBy: HrOrgPerson | null;
  clearedAt: string | null;
  note: string;
  can: { clear: boolean; reopen: boolean; remind: boolean };
}

/* ---------- Final settlement ---------- */

export const hrSettlementDayKinds = ["WORKING", "CALENDAR"] as const;
export type HrSettlementDayKind = (typeof hrSettlementDayKinds)[number];
export const HR_SETTLEMENT_DAY_KIND_LABELS: Record<HrSettlementDayKind, string> = { WORKING: "working days", CALENDAR: "calendar days" };

/** NOT_SET: an exit from before this feature. */
export const hrSettlementStates = ["NOT_SET", "WAITING", "DUE_SOON", "DUE_TODAY", "OVERDUE", "PAID_ON_TIME", "PAID_LATE", "PAID"] as const;
export type HrSettlementState = (typeof hrSettlementStates)[number];
export const HR_SETTLEMENT_STATE_LABELS: Record<HrSettlementState, string> = {
  NOT_SET: "No due date",
  WAITING: "Waiting",
  DUE_SOON: "Due soon",
  DUE_TODAY: "Due today",
  OVERDUE: "Overdue",
  PAID_ON_TIME: "Paid on time",
  PAID_LATE: "Paid late",
  PAID: "Paid"
};
/** Pure. Days are YYYY-MM-DD; `today` is the workspace's own day, sent by the server. */
export function hrSettlementState(s: { dueOn: string | null; paidOn: string | null; warnFrom: string | null }, today: string): HrSettlementState {
  if (s.paidOn !== null) {
    if (s.dueOn === null) return "PAID";
    return s.paidOn <= s.dueOn ? "PAID_ON_TIME" : "PAID_LATE";
  }
  if (s.dueOn === null) return "NOT_SET";
  if (today > s.dueOn) return "OVERDUE";
  if (today === s.dueOn) return "DUE_TODAY";
  return s.warnFrom !== null && today >= s.warnFrom ? "DUE_SOON" : "WAITING";
}
export interface HrExitSettlement {
  status: HrExitFnfStatus;
  state: HrSettlementState;
  dueOn: string | null;
  /** The rule this exit started with. */
  days: number | null;
  dayKind: HrSettlementDayKind | null;
  paidOn: string | null;
  /** Who signed the figures off (the second person), and when. */
  signedOffBy: HrOrgPerson | null;
  signedOffAt: string | null;
  /** Who set the paid day. */
  paidBy: HrOrgPerson | null;
  can: { setPaid: boolean };
}
/** The day the money was paid, once the settlement is signed off. null takes a wrong day back. */
export const hrSettlementPaidSchema = z.strictObject({ seen, paidOn: day.nullable() });
export type HrSettlementPaidInput = z.infer<typeof hrSettlementPaidSchema>;

/* ---------- Handover ---------- */

/** REPORT: somebody who reports to the person. APPROVAL: a request that waits for the person. */
export const hrHandoverKinds = ["TICKET", "PROJECT", "REPORT", "APPROVAL"] as const;
export type HrHandoverKind = (typeof hrHandoverKinds)[number];
export const HR_HANDOVER_KIND_LABELS: Record<HrHandoverKind, string> = { TICKET: "Tickets", PROJECT: "Projects", REPORT: "Team members", APPROVAL: "Approvals" };
/** GONE: closed, or already with somebody else. */
export const hrHandoverStates = ["OPEN", "PLANNED", "DONE", "GONE"] as const;
export type HrHandoverState = (typeof hrHandoverStates)[number];
export const HR_HANDOVER_STATE_LABELS: Record<HrHandoverState, string> = { OPEN: "No new owner", PLANNED: "New owner chosen", DONE: "Handed over", GONE: "No longer open" };

export const HR_HANDOVER_NOTE_MAX = 500;
export const HR_HANDOVER_SAVE_MAX = 200;
export const HR_HANDOVER_APPLY_MAX = 100;
/** Of one kind. More is said by `more`. */
export const HR_HANDOVER_LIST_MAX = 500;

const handoverItem = { kind: z.enum(hrHandoverKinds), itemId: id, seen: seenOrNew };
const handoverKey = (i: { kind: string; itemId: string }) => `${i.kind}:${i.itemId}`;
/** Plans only: nothing changes hands yet. */
export const hrHandoverSaveSchema = z.strictObject({
  items: z
    .array(z.strictObject({ ...handoverItem, newOwnerId: id.nullable(), note: optional(HR_HANDOVER_NOTE_MAX) }))
    .min(1, "Choose at least one line.")
    .max(HR_HANDOVER_SAVE_MAX, `Save up to ${HR_HANDOVER_SAVE_MAX} lines at a time.`)
    .refine((all) => uniqueBy(all, handoverKey), "Each line can be listed once.")
});
export type HrHandoverSaveInput = z.infer<typeof hrHandoverSaveSchema>;
/** Hands planned lines over now. Each line stands alone: one that fails does not stop the others. */
export const hrHandoverApplySchema = z.strictObject({
  items: z
    .array(z.strictObject({ ...handoverItem, seen }))
    .min(1, "Choose at least one line.")
    .max(HR_HANDOVER_APPLY_MAX, `Hand over up to ${HR_HANDOVER_APPLY_MAX} lines at a time.`)
    .refine((all) => uniqueBy(all, handoverKey), "Each line can be listed once.")
});
export type HrHandoverApplyInput = z.infer<typeof hrHandoverApplySchema>;

/** Why somebody is suggested. */
export const hrHandoverSuggestReasons = ["RESOLVED_HERE", "ON_PROJECT", "MANAGER"] as const;
export type HrHandoverSuggestReason = (typeof hrHandoverSuggestReasons)[number];
export const HR_HANDOVER_SUGGEST_REASON_LABELS: Record<HrHandoverSuggestReason, string> = {
  RESOLVED_HERE: "Resolved the most tickets in this project lately",
  ON_PROJECT: "Already works on this project",
  MANAGER: "Manager of the person who leaves"
};

export interface HrHandoverRow {
  kind: HrHandoverKind;
  itemId: string;
  /** 0: nothing saved yet. */
  seen: number;
  /** "WEB-123". null when there is none. */
  code: string | null;
  /** null: this reader may not open it. The page then says "A ticket in a project you cannot open". */
  title: string | null;
  detail: string;
  link: string | null;
  /** By a fixed rule, never by AI (D11). */
  suggested: HrOrgPerson | null;
  /** null without a suggestion. */
  suggestedWhy: HrHandoverSuggestReason | null;
  newOwner: HrOrgPerson | null;
  /** The new owner is leaving too: a warning for HR (hr:view). Always false for everybody else, who are not told that a colleague leaves. */
  newOwnerLeaving: boolean;
  note: string;
  state: HrHandoverState;
  doneAt: string | null;
  can: { plan: boolean; apply: boolean };
  /** Why it cannot be handed over from here: "An admin changes this in Users." */
  why: string | null;
}
export interface HrHandoverView {
  exitId: string;
  /** Of the leaver, as `employeeCode` and `managerName` below. */
  designation: string;
  employeeCode: string | null;
  managerName: string | null;
  /** The workspace's own day, for "Tomorrow" and "3 days left". */
  today: string;
  lastWorkingDate: string;
  person: HrOrgPerson;
  rows: HrHandoverRow[];
  /** Kinds with more than HR_HANDOVER_LIST_MAX lines. */
  more: HrHandoverKind[];
  counts: { open: number; planned: number; done: number };
  /** Places that name the person and are changed elsewhere: "Approval chain: Offer", "Head of Engineering". */
  namedIn: Array<{ label: string; link: string | null }>;
  can: { plan: boolean; apply: boolean; draft: boolean };
}
export interface HrHandoverApplyResult {
  view: HrHandoverView;
  done: number;
  failed: Array<{ kind: HrHandoverKind; itemId: string; message: string }>;
}
/** AI: a note for each ticket and project. Nothing is saved until a person saves it. */
export const HR_HANDOVER_DRAFT_MAX = 40;
export const hrHandoverDraftSchema = z.strictObject({
  items: z
    .array(z.strictObject({ kind: z.enum(["TICKET", "PROJECT"]), itemId: id }))
    .min(1, "Choose at least one line.")
    .max(HR_HANDOVER_DRAFT_MAX, `Draft up to ${HR_HANDOVER_DRAFT_MAX} notes at a time.`)
    .refine((all) => uniqueBy(all, handoverKey), "Each line can be listed once.")
});
export type HrHandoverDraftInput = z.infer<typeof hrHandoverDraftSchema>;
export interface HrHandoverDraft {
  notes: Array<{ kind: "TICKET" | "PROJECT"; itemId: string; note: string }>;
  /** "Written from 12 tickets and 2 projects. Names were left out." */
  source: string;
}

/* ---------- The exit work page ---------- */

export interface HrExitPosition {
  /** Empty, as `code` and `title`: the person holds no position. The request then names the person. */
  id: string;
  code: string;
  title: string;
  vacant: boolean;
  /** The first vacant day: past or still to come. */
  vacantFrom: string | null;
  requisition: { id: string; code: string } | null;
  /** The hiring request form, filled in. null: not possible, `why` says so. */
  requestPath: string | null;
  why: string | null;
}
export interface HrExitLetter {
  kind: "RELIEVING" | "EXPERIENCE";
  letter: { id: string; code: string; status: string; issuedAt: string | null; issuedBy: HrOrgPerson | null } | null;
  can: { make: boolean; open: boolean };
  /** "The last working day is 21 December. It can be issued from then on." */
  why: string | null;
}
export interface HrExitReturnedAsset {
  id: string;
  code: string;
  type: string;
  model: string;
  returnedOn: string;
}
/** Everything after "accepted" on one page. A part the reader has no right to is null, not empty. */
export interface HrExitWork {
  exitId: string;
  /** Of the exit row: settlement writes send it back. */
  seen: number;
  person: HrOrgPerson;
  designation: string;
  department: string;
  /** null also for the people named for a clearance area, who get the designation and department only. */
  employeeCode: string | null;
  managerName: string | null;
  status: HrExitStatus;
  lastWorkingDate: string;
  /** The workspace's own day. */
  today: string;
  /** The reader works in HR. Others see the areas they answer for, and nothing about type or reason. */
  hr: boolean;
  /** Empty while clearance is off or has not started. */
  areas: HrClearanceAreaView[];
  /** By the areas shown and hidden: "3 of 4 cleared". */
  cleared: { done: number; total: number };
  settlement: HrExitSettlement | null;
  handover: { open: number; planned: number; done: number } | null;
  position: HrExitPosition | null;
  /** Given back since the exit was accepted, oldest first. null outside HR and the area that takes equipment back. */
  equipmentReturned: HrExitReturnedAsset[] | null;
  letters: HrExitLetter[] | null;
  can: { startClearance: boolean };
}
export const hrExitWorkFilters = ["MINE", "OPEN", "SETTLEMENT", "DONE"] as const;
export type HrExitWorkFilter = (typeof hrExitWorkFilters)[number];
export interface HrExitWorkRow {
  exitId: string;
  person: HrOrgPerson;
  designation: string;
  lastWorkingDate: string;
  /** What waits for this reader. Empty: nothing. */
  areas: HrClearanceArea[];
  handover: boolean;
  cleared: { done: number; total: number };
  /** null for readers outside HR and Finance. */
  settlement: { state: HrSettlementState; dueOn: string | null } | null;
}
export interface HrExitWorkList {
  items: HrExitWorkRow[];
  total: number;
  page: number;
  /** Waiting for this reader. */
  mine: number;
  /** The workspace's own day. */
  today: string;
}
export const HR_EXIT_WORK_PAGE_SIZE = 50;

/** On the leaver's own page. No notes, names of areas only. */
export interface HrMyLeaving {
  exitId: string;
  lastWorkingDate: string;
  /** The workspace's own day. */
  today: string;
  toReturn: Array<{ code: string; type: string; model: string }>;
  /** Drafts are named because nobody can send them after the last day. */
  expenses: { drafts: number; waiting: number; toBePaid: number };
  areas: Array<{ area: HrClearanceArea; done: boolean }>;
  settlement: { dueOn: string | null; paidOn: string | null };
  handover: boolean;
}

/* ---------- Numbers and themes ---------- */

/** No group below this size is shown on its own. */
export const HR_EXIT_SMALL_GROUP = 5;
export interface HrHiddenCounts {
  items: Array<{ name: string; count: number }>;
  /** The small groups together, when they are enough people. */
  others: number | null;
  /** Fewer people than the smallest group in all: no group is shown. */
  hidden: boolean;
  /** null when `hidden`. */
  total: number | null;
}
/**
 * Pure. Small groups go into "others". When those are still too few, the smallest shown groups join them, because the
 * number of leavers stands on the same page and a group that is only left out could be worked out from it.
 */
export function hrHideSmallCounts(all: ReadonlyArray<{ name: string; count: number }>, smallest: number = HR_EXIT_SMALL_GROUP): HrHiddenCounts {
  const sum = (list: ReadonlyArray<{ count: number }>) => list.reduce((n, i) => n + i.count, 0);
  const total = sum(all);
  if (total > 0 && total < smallest) return { items: [], others: null, hidden: true, total: null };
  let items = all.filter((i) => i.count >= smallest).map(({ name, count }) => ({ name, count }));
  let pool = total - sum(items);
  while (pool > 0 && pool < smallest) {
    const least = Math.min(...items.map((i) => i.count));
    // Groups of the same size join together, so the order of the list decides nothing.
    pool += sum(items.filter((i) => i.count === least));
    items = items.filter((i) => i.count !== least);
  }
  return { items, others: pool > 0 ? pool : null, hidden: false, total };
}

/** Leavers per hundred people, in tenths: 83 is 8.3%. null without people. Pure, whole numbers, half goes up. */
export function hrAttritionTenths(leavers: number, headcounts: readonly number[]): number | null {
  const people = headcounts.reduce((n, h) => n + h, 0);
  if (people <= 0) return null;
  return Math.floor((2 * leavers * 1000 * headcounts.length + people) / (2 * people));
}
/** Twelve whole months. */
export interface HrExitNearest {
  exitId: string;
  person: HrOrgPerson;
  day: string;
}
export interface HrExitNumbers {
  /** "2026-01" to "2026-12". */
  from: string;
  to: string;
  /** The workspace's own day. */
  today: string;
  leavers: number;
  resigned: number;
  /** The mean of the headcounts at the start of each month and at the end, whole. */
  averageHeadcount: number;
  attritionTenths: number | null;
  /** Left within one year of joining. */
  early: number;
  settlement: { measured: number; onTime: number };
  /** Main reason in the exit interview. */
  reasons: HrHiddenCounts;
  departments: HrHiddenCounts;
  /** Now, not of the period. */
  /** `open`: handed in or accepted. `lastDayThisMonth`: accepted, with the last day in the month of `today`. */
  now: { open: number; lastDayThisMonth: number; settlementDueIn7Days: number; settlementOverdue: number; clearanceLate: number };
  /** The next settlements that are due or overdue, at most five; never the reader's own. */
  nextSettlements: Array<{ exitId: string; person: HrOrgPerson; dueOn: string }>;
  /** Who stands behind a count of `now`: the earliest day first. `day` is the due date, or the last working day of a late clearance. null at 0. */
  nearest: Record<"settlementDue" | "settlementOverdue" | "clearanceLate", HrExitNearest | null>;
  can: { export: boolean; themes: boolean };
}
/** The last month of the twelve: June or December only, so that two periods a month apart cannot be compared to find one person. Left out: the last of these that is over. */
export const hrExitNumbersQuerySchema = z.strictObject({ to: z.string().regex(/^20\d{2}-(06|12)$/, "Choose June or December.").optional() });

export const HR_EXIT_THEMES_MIN = 5;
export const HR_EXIT_THEMES_NOTE = "AI grouped these from exit interviews of at least five people. Names were left out. It can be wrong: read the interviews before you act.";
export interface HrExitThemes {
  from: string;
  to: string;
  /** null: fewer than five interviews with text, so nothing was sent to AI. */
  themes: Array<{ title: string; detail: string; /** Five people or more said it; never a smaller number. */ often: boolean }> | null;
}

/* ---------- Settings: Exits and probation ---------- */

export const HR_CLEARANCE_OWNERS_MAX = 10;
export const hrExitSettingsInputSchema = z
  .strictObject({
    version: z.number().int().min(0),
    /** Off (the default): exits work as before, with their checklist only. */
    clearanceOn: z.boolean(),
    areas: z
      .array(
        z.strictObject({
          area: z.enum(hrClearanceAreas),
          on: z.boolean(),
          /** Never for MANAGER: that is the person's manager. Empty: HR does it. */
          ownerIds: z.array(id).max(HR_CLEARANCE_OWNERS_MAX, "Choose 10 people or fewer.").refine((all) => uniqueBy(all, (p) => p), "Each person can be chosen once."),
          checks: z.array(z.enum(hrClearanceChecks)).max(hrClearanceChecks.length)
        })
      )
      .length(hrClearanceAreas.length)
      .refine((all) => uniqueBy(all, (a) => a.area), "Each area is listed once.")
      .refine((all) => all.every((a) => a.area !== "MANAGER" || a.ownerIds.length === 0), "The manager's area is always done by the person's manager."),
    /** The areas are asked this many days before the last working day, or at once when that has passed. */
    askDaysBefore: wholeBetween(0, 90, "Enter 0 to 90 days."),
    settlementDays: wholeBetween(1, 90, "Enter 1 to 90 days."),
    settlementDayKind: z.enum(hrSettlementDayKinds),
    /** Alerts start this many days before the due date. They go on until the settlement is paid. */
    settlementWarnDays: wholeBetween(0, 30, "Enter 0 to 30 days.")
  })
  .refine((s) => !s.clearanceOn || s.areas.some((a) => a.on), { path: ["areas"], message: "Switch on at least one area." })
  .refine((s) => !s.clearanceOn || hrClearanceChecks.every((c) => s.areas.filter((a) => a.on && a.checks.includes(c)).length === 1), {
    path: ["areas"],
    message: "Handover, equipment and expenses each belong to exactly one area that is on."
  });
export type HrExitSettingsInput = z.infer<typeof hrExitSettingsInputSchema>;
export const HR_DEFAULT_EXIT_SETTINGS: Readonly<HrExitSettingsInput> = {
  version: 0,
  clearanceOn: false,
  areas: [
    { area: "MANAGER", on: true, ownerIds: [], checks: ["HANDOVER"] },
    { area: "IT", on: true, ownerIds: [], checks: ["ASSETS"] },
    { area: "FINANCE", on: true, ownerIds: [], checks: ["EXPENSES"] },
    { area: "ADMIN", on: true, ownerIds: [], checks: [] }
  ],
  askDaysBefore: 14,
  settlementDays: 2,
  settlementDayKind: "WORKING",
  settlementWarnDays: 2
};
export const HR_SETTLEMENT_LEGAL_NOTE = "India's labour codes are reported to ask for final wages within two working days. Check the number with your adviser: states differ.";
export interface HrExitSettingsView extends HrExitSettingsInput {
  owners: HrOrgPerson[];
  /** Read here, changed under Attendance settings by those who may. */
  probation: { on: boolean; months: number; reminderDays: number; canEdit: boolean };
}

/* ==================== PAY ==================== */

/** Beside every figure on a pay page. */
export const HR_PAY_NOTE = "Yearly gross amounts, as agreed. Tax, PF, ESI and payslips are worked out by your payroll provider, not here.";
/** The same note where Salary and tax is switched on: the company may work out pay here or with a provider, month by month. */
export const HR_PAY_NOTE_WITH_SALARY = "Yearly gross amounts, as agreed. Your company may work out monthly pay here or with a payroll provider; ask HR which. TimeSphere moves no money and files nothing.";
export type HrPay = HrOfferPay;
export const hrPaySchema = hrOfferPaySchema;

export const hrPayReasons = ["JOINING", "ANNUAL_REVIEW", "PROMOTION", "ROLE_CHANGE", "MARKET", "CORRECTION", "OTHER"] as const;
export type HrPayReason = (typeof hrPayReasons)[number];
export const HR_PAY_REASON_LABELS: Record<HrPayReason, string> = {
  JOINING: "Joining pay",
  ANNUAL_REVIEW: "Yearly review",
  PROMOTION: "Promotion",
  ROLE_CHANGE: "Change of role",
  MARKET: "Market adjustment",
  CORRECTION: "Correction",
  OTHER: "Other"
};
/** LOAD: brought in from a file on first use. */
export const hrPaySources = ["TYPED", "OFFER", "ROUND", "LOAD"] as const;
export type HrPaySource = (typeof hrPaySources)[number];

/* ---------- Sums, the same in the browser and on the server ---------- */

const HUNDRED_PERCENT = 10_000;
/** A raise in hundredths of a percent (850 is 8.5%). Every line grows by it, rounded half up to a whole amount. */
export function hrRaisePay(pay: HrPay, hundredths: number): HrPay {
  const factor = BigInt(HUNDRED_PERCENT + hundredths);
  const whole = BigInt(HUNDRED_PERCENT);
  const grow = (amount: number) => Number((BigInt(amount) * factor * BigInt(2) + whole) / (whole * BigInt(2)));
  return { currency: pay.currency, lines: pay.lines.map((l) => ({ ...l, amount: grow(l.amount) })) };
}
/** From one total to another in hundredths of a percent, towards zero. null without a first amount. */
export function hrPayChange(before: number, after: number): number | null {
  if (before <= 0) return null;
  return Number((BigInt(after - before) * BigInt(HUNDRED_PERCENT)) / BigInt(before));
}
/** "8.5%", "-2.25%". */
export function formatHrPayChange(hundredths: number): string {
  const size = Math.abs(hundredths);
  const cents = size % 100;
  const rest = cents === 0 ? "" : "." + String(cents).padStart(2, "0").replace(/0$/, "");
  return `${hundredths < 0 ? "-" : ""}${Math.floor(size / 100)}${rest}%`;
}
/** Basic pay and DA against the setting. `minPercent` 0: never a warning. The one rule for offers and pay records. */
export function hrPayBasic(pay: Pick<HrPay, "lines">, minPercent: number): { basic: number; total: number; percent: number; ok: boolean } {
  const total = hrPayTotal(pay);
  const basic = pay.lines.reduce((sum, l) => (l.basic ? sum + l.amount : sum), 0);
  const percent = total === 0 ? 0 : Math.floor((basic * 100) / total);
  return { basic, total, percent, ok: minPercent === 0 || basic * 100 >= total * minPercent };
}

/* ---------- One person's pay ---------- */

export const HR_PAY_BACK_DAYS = 366;
export const HR_PAY_AHEAD_DAYS = 366;
/** Asks a second person to approve a new record. Another one from the same day is replaced by it and stays in the history. */
export const hrPayChangeSchema = z.strictObject({
  /** HrPersonPay.seen. */
  seen: seenOrNew,
  effectiveFrom: day,
  pay: hrPaySchema,
  reason: z.enum(hrPayReasons, "Choose a reason."),
  /** The approver reads it. The person does not. */
  note: optional(500),
  /** The figures were taken from the accepted offer and not changed. The server checks that. */
  fromOffer: z.boolean()
});
export type HrPayChangeInput = z.infer<typeof hrPayChangeSchema>;
/** Asks a second person to take a record out: one that has not started, or a wrong one. */
export const hrPayRemoveSchema = z.strictObject({ seen: seenOrNew, recordId: id, note: required("Say why it is wrong.", 500) });
export type HrPayRemoveInput = z.infer<typeof hrPayRemoveSchema>;

/** REPLACED and REMOVED are history: they never count. */
export const hrPayRecordStates = ["CURRENT", "UPCOMING", "PAST", "REPLACED", "REMOVED"] as const;
export type HrPayRecordState = (typeof hrPayRecordStates)[number];
export const HR_PAY_RECORD_STATE_LABELS: Record<HrPayRecordState, string> = { CURRENT: "Now", UPCOMING: "From a later day", PAST: "Earlier", REPLACED: "Replaced", REMOVED: "Taken out" };
export interface HrPayRecordView {
  id: string;
  effectiveFrom: string;
  state: HrPayRecordState;
  pay: HrPay;
  total: number;
  reason: HrPayReason;
  note: string;
  source: HrPaySource;
  round: HrNamed | null;
  preparedBy: HrOrgPerson | null;
  approvedBy: HrOrgPerson | null;
  approvedAt: string;
  /** Against the record before it, in the same currency. */
  change: number | null;
  basic: { percent: number; ok: boolean };
}
export interface HrPersonPay {
  person: HrOrgPerson;
  about: { employeeCode: string | null; designation: string; department: string; manager: string | null };
  /** Who could approve a change that this reader asks for now: the second person. Names only. */
  approvers: HrOrgPerson[];
  /** Raised by every record that is added or taken out. 0: none yet. */
  seen: number;
  /** Newest first. */
  records: HrPayRecordView[];
  /** One at a time. */
  waiting: { requestId: string; since: string; by: HrOrgPerson | null; canWithdraw: boolean } | null;
  /** From the accepted offer, while there is no record. */
  offer: { code: string; joiningDate: string; pay: HrPay } | null;
  components: HrPayComponent[];
  currency: HrPayCurrency;
  minBasicPercent: number;
  can: { propose: boolean };
}
/** GET /pay/me. No notes, no names, nothing that has not started. */
export interface HrMyPay {
  /** false: the company keeps this off, or has no record. The page then says who to ask. */
  shown: boolean;
  /** The workspace's parts, for their order and for a part that is not paid. */
  components: HrPayComponent[];
  records: Array<Pick<HrPayRecordView, "id" | "effectiveFrom" | "pay" | "total" | "reason"> & { state: "CURRENT" | "PAST" }>;
}

export const hrPayListFilters = ["ALL", "MISSING", "WAITING", "UPCOMING"] as const;
export type HrPayListFilter = (typeof hrPayListFilters)[number];
/** The list has no amounts: a figure is read one person at a time, and each reading is logged. */
export interface HrPayPersonRow {
  person: HrOrgPerson;
  employeeCode: string | null;
  designation: string;
  department: string;
  since: string | null;
  upcomingFrom: string | null;
  waiting: boolean;
}
export interface HrPayPeople {
  items: HrPayPersonRow[];
  total: number;
  page: number;
  numbers: { people: number; missing: number; waiting: number; upcoming: number };
  can: { round: boolean; load: boolean; configure: boolean };
}
export const HR_PAY_PAGE_SIZE = 50;

/* ---------- Pay reviews: many proposals, one budget, one approval ---------- */

/** REVIEW: raises and promotions. LOAD: today's pay of many people from a file. */
export const hrPayRoundKinds = ["REVIEW", "LOAD"] as const;
export type HrPayRoundKind = (typeof hrPayRoundKinds)[number];
/** WAITING: a second person is deciding. APPLYING: approved, and records are being written. */
export const hrPayRoundStatuses = ["DRAFT", "WAITING", "APPLYING", "DONE", "CANCELLED"] as const;
export type HrPayRoundStatus = (typeof hrPayRoundStatuses)[number];
export const HR_PAY_ROUND_STATUS_LABELS: Record<HrPayRoundStatus, string> = { DRAFT: "Being prepared", WAITING: "Waiting for approval", APPLYING: "Being applied", DONE: "Done", CANCELLED: "Cancelled" };
export const HR_PAY_ROUND_PEOPLE_MAX = 1000;

const roundFields = {
  name: required("Name the pay review.", 80),
  effectiveFrom: day,
  /** For a year, for all raises together. null: no budget. */
  budget: z.number("Enter a whole amount for the year.").int("Enter a whole amount for the year.").min(0, "Enter a whole amount for the year.").max(1_000_000_000_000, "This amount is too large.").nullable(),
  /** Managers put proposals for their own team until `proposeBy`. Needs the setting "Managers see their team's pay". */
  managersPropose: z.boolean(),
  proposeBy: day.nullable()
};
type RoundRules = { managersPropose: boolean; proposeBy: string | null };
const proposeByFits = (r: RoundRules) => r.managersPropose === (r.proposeBy !== null);
const PROPOSE = { path: ["proposeBy"], message: "Choose the last day for the managers' proposals." };
export const hrPayRoundCreateSchema = z
  .strictObject({
    ...roundFields,
    kind: z.enum(hrPayRoundKinds),
    currency: z.enum(hrPayCurrencies, "Choose a currency."),
    /** A closed or open cycle: its published ratings are shown beside the people. null: without one. */
    cycleId: id.nullable(),
    /** Empty: everybody. */
    departmentIds: z.array(id).max(100).refine((all) => uniqueBy(all, (d) => d), "Each department can be listed once.")
  })
  .refine(proposeByFits, PROPOSE)
  .refine((r) => r.kind === "REVIEW" || (!r.managersPropose && r.cycleId === null && r.budget === null), { path: ["kind"], message: "Loading today's pay has no budget, review or proposals." });
export type HrPayRoundCreateInput = z.infer<typeof hrPayRoundCreateSchema>;
export const hrPayRoundSaveSchema = z.strictObject({ seen, ...roundFields }).refine(proposeByFits, PROPOSE);
export type HrPayRoundSaveInput = z.infer<typeof hrPayRoundSaveSchema>;

export const hrPayDecisions = ["OPEN", "NO_CHANGE", "RAISE", "PROMOTION"] as const;
export type HrPayDecision = (typeof hrPayDecisions)[number];
export const HR_PAY_DECISION_LABELS: Record<HrPayDecision, string> = { OPEN: "Not decided", NO_CHANGE: "No change", RAISE: "Raise", PROMOTION: "Promotion" };
export const hrPayProposalSchema = z
  .strictObject({
    seen,
    decision: z.enum(hrPayDecisions),
    /** The whole new pay, not the difference. */
    pay: hrPaySchema.nullable(),
    /** The new designation, for a promotion. */
    designationId: id.nullable(),
    note: optional(500)
  })
  .refine((p) => (p.decision === "RAISE" || p.decision === "PROMOTION") === (p.pay !== null), { path: ["pay"], message: "Enter the new pay." })
  .refine((p) => (p.decision === "PROMOTION") === (p.designationId !== null), { path: ["designationId"], message: "Choose the new designation." });
export type HrPayProposalInput = z.infer<typeof hrPayProposalSchema>;
/** Several lines at once: POST /pay/rounds/:id/lines/bulk. */
export const HR_PAY_BULK_MAX = 200;
/** Hundredths of a percent: 100%. */
export const HR_PAY_RAISE_MAX = 10_000;
export const hrPayBulkSchema = z.discriminatedUnion("kind", [
  /** Raises every line the caller may write that is still "Not decided" by one percent (850 is 8.5%). A line with a problem is skipped. */
  z.strictObject({
    kind: z.literal("RAISE_OPEN"),
    hundredths: z.number("Enter a percent above 0.").int("Enter a percent with two decimals at most.").min(1, "Enter a percent above 0.").max(HR_PAY_RAISE_MAX, "Enter 100% or less.")
  }),
  /** Each with the version of its line that the caller saw. All of them are saved, or none. */
  z.strictObject({
    kind: z.literal("LINES"),
    lines: z
      .array(z.strictObject({ lineId: id, proposal: hrPayProposalSchema }))
      .min(1, "Choose at least one line.")
      .max(HR_PAY_BULK_MAX, `Save up to ${HR_PAY_BULK_MAX} lines at a time.`)
      .refine((all) => uniqueBy(all, (l) => l.lineId), "Each line can be saved once.")
  })
]);
export type HrPayBulkInput = z.infer<typeof hrPayBulkSchema>;
/** `overBudgetNote` is needed when the raises cost more than the budget (422 HR_PAY_OVER_BUDGET). The approver reads it. */
export const hrPayRoundSubmitSchema = z.strictObject({ seen, overBudgetNote: optional(500) });
export type HrPayRoundSubmitInput = z.infer<typeof hrPayRoundSubmitSchema>;
/** The body of ask, cancel, and of anything else that needs only the version. */
export const hrPayRoundSeenSchema = z.strictObject({ seen });

/** Why a line cannot go in, or was left out on applying. The page has the words. */
export const hrPayRowProblems = ["NO_PAY", "OTHER_CURRENCY", "LOWER", "PAY_CHANGED", "WAITING", "LEFT", "LEAVING", "DESIGNATION_GONE"] as const;
export type HrPayRowProblem = (typeof hrPayRowProblems)[number];
export const HR_PAY_ROW_PROBLEM_TEXT: Record<HrPayRowProblem, string> = {
  NO_PAY: "There is no pay record yet. Add one first.",
  OTHER_CURRENCY: "Paid in another currency. Change this pay on the person's page.",
  LOWER: "The new pay is lower. A pay review only raises pay.",
  PAY_CHANGED: "The pay changed since this line was made. Refresh the line.",
  WAITING: "Another change of this pay waits for approval.",
  LEFT: "This person has left.",
  LEAVING: "This person is leaving.",
  DESIGNATION_GONE: "The new designation is no longer in use."
};
export interface HrPayRoundLine {
  id: string;
  seen: number;
  person: HrOrgPerson;
  employeeCode: string | null;
  designation: string;
  department: string;
  manager: HrOrgPerson | null;
  current: { pay: HrPay; total: number; since: string } | null;
  /** Published ones only, and only when the reader may see them in Performance. */
  rating: string | null;
  promotionSuggested: boolean | null;
  decision: HrPayDecision;
  pay: HrPay | null;
  total: number | null;
  change: number | null;
  basicOk: boolean | null;
  newDesignation: HrNamed | null;
  note: string;
  proposedBy: HrOrgPerson | null;
  problem: HrPayRowProblem | null;
  /** After approval. */
  applied: boolean | null;
  /** Managers only: something here starts on a later day, which the person does not see yet either. Pay, decision and note are left out. */
  hidden?: boolean;
  can: { edit: boolean; refresh: boolean };
}
export interface HrPayRoundRow {
  id: string;
  name: string;
  kind: HrPayRoundKind;
  status: HrPayRoundStatus;
  effectiveFrom: string;
  cycle: HrNamed | null;
  people: number;
  open: number;
  proposeBy: string | null;
}
export interface HrPayRoundView extends HrPayRoundRow {
  seen: number;
  currency: HrPayCurrency;
  managersPropose: boolean;
  /** When the managers were last asked. */
  askedAt: string | null;
  /**
   * The reader stands in this review themselves. Their own raise must not follow from the totals: `money` is null, `people`, `open` and
   * `counts` leave their line out, and a colleague changes the frame and sends it (403 HR_PAY_OWN_LINE). The other lines stay theirs to write.
   */
  ownLine: boolean;
  /** null for a manager, who sees their own team's lines and no total, and with `ownLine`. `cost`: what the raises add in a year. */
  money: { budget: number | null; cost: number; left: number | null; over: boolean } | null;
  counts: Record<HrPayDecision, number> & { problems: number; belowBasic: number };
  /** Empty: made for everybody. */
  departments: HrNamed[];
  /** The parts of the pay settings: which columns of a file count as basic pay. Empty for a manager. */
  components: HrPayComponent[];
  /** Who could approve it as it is now. Empty for a manager. */
  approvers: HrOrgPerson[];
  overBudgetNote: string;
  waiting: { requestId: string; since: string; by: HrOrgPerson | null } | null;
  createdBy: HrOrgPerson | null;
  approvedBy: HrOrgPerson | null;
  approvedAt: string | null;
  /** `edit`: the frame and the budget. `lines`: this reader writes lines now, one by one or with /lines/bulk; also a manager who was asked. */
  can: { edit: boolean; lines: boolean; ask: boolean; submit: boolean; withdraw: boolean; cancel: boolean; load: boolean; export: boolean };
}
export const hrPayLineFilters = ["ALL", "OPEN", "RAISE", "PROMOTION", "NO_CHANGE", "PROBLEM", "LEFT_OUT"] as const;
export type HrPayLineFilter = (typeof hrPayLineFilters)[number];
export interface HrPayRoundLines {
  items: HrPayRoundLine[];
  total: number;
  page: number;
}
/** "My team's proposals". */
export interface HrPayRoundList {
  items: HrPayRoundRow[];
  total: number;
  page: number;
}
/** The answer to a saved line: the line, and the money that changed with it. */
export interface HrPayLineSaved {
  line: HrPayRoundLine;
  round: Pick<HrPayRoundView, "seen" | "money" | "counts" | "open">;
}
/** The answer to /lines/bulk. The lines have new versions: read the page of lines again. */
export interface HrPayBulkSaved {
  saved: number;
  /** RAISE_OPEN: lines left undecided because of a problem. */
  skipped: number;
  round: HrPayLineSaved["round"];
}

export const HR_PAY_LOAD_MAX = 500;
/** CSV rows, split by the browser. An amount is text: the server refuses anything but whole digits (commas are allowed). */
export const hrPayLoadSchema = z.strictObject({
  seen,
  dryRun: z.boolean(),
  /** The names of the pay columns, in order. */
  parts: z.array(z.strictObject({ label: required("Name every pay column.", 60), basic: z.boolean() })).min(1, "Add at least one pay column.").max(20, "Use 20 pay columns or fewer.").refine((all) => uniqueBy(all, (p) => nameKey(p.label)), "Each name can be used once."),
  rows: z
    .array(z.strictObject({ /** Work email or employee code. */ person: z.string().max(300), effectiveFrom: z.string().max(40), amounts: z.array(z.string().max(40)).max(20) }))
    .min(1, "The file has no rows.")
    .max(HR_PAY_LOAD_MAX, `Load up to ${HR_PAY_LOAD_MAX} people at a time.`)
});
export type HrPayLoadInput = z.infer<typeof hrPayLoadSchema>;
export interface HrPayLoadResult {
  /** With dryRun: how many would be. */
  added: number;
  /** `row` is 1 for the first person. With any error nothing is added. No text of the file is repeated. */
  errors: Array<{ row: number; message: string }>;
}

/* ---------- The payroll export ---------- */

/** After the existing columns, and only when they are asked for. "part" columns are one per component in the settings, in that order. */
export const HR_PAYROLL_PAY_LABELS = { payTotal: "Annual pay", payCurrency: "Pay currency", payFrom: "Pay effective from", payOther: "Other pay" } as const;
/** Before the export. No amounts. */
export interface HrPayExportCheck {
  month: string;
  /** false: `why` says what is missing (setting, permission, module). */
  allowed: boolean;
  why: string | null;
  withPay: number;
  withoutPay: number;
  /** Records approved after the month was locked that change a figure of this month. */
  changedAfterLock: number;
}

/* ---------- Settings: Pay records ---------- */

const componentId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const hrPayComponentSchema = z.strictObject({
  id: componentId,
  label: required("Name this part of the pay.", 60),
  /** Counts as basic pay or DA. */
  basic: z.boolean()
});
export type HrPayComponent = z.infer<typeof hrPayComponentSchema>;
export const HR_PAY_STAFF_MAX = 20;
export const hrPaySettingsInputSchema = z.strictObject({
  version: z.number().int().min(0),
  /** What the pay form starts with, and the columns of the payroll export. Other names stay possible. */
  components: z
    .array(hrPayComponentSchema)
    .min(1, "Keep at least one part.")
    .max(20, "Use 20 parts or fewer.")
    .refine((all) => uniqueBy(all, (c) => c.id) && uniqueBy(all, (c) => nameKey(c.label)), "Each name can be used once."),
  currency: z.enum(hrPayCurrencies, "Choose a currency."),
  /** The same stored value as in "Interviews and offers". 0: never warn. */
  minBasicPercent: wholeBetween(0, 100, "Enter 0 to 100."),
  /**
   * The minBasicPercent the page was loaded with. The value is written only when the caller changed it, and refused (409
   * HR_PAY_SETTINGS_CHANGED) when it was changed elsewhere meanwhile. Left out: any other value than the stored one is refused.
   */
  minBasicPercentSeen: z.number().int().min(0).max(100).optional(),
  /** People who work in HR without the pay permission and may see and prepare pay. They can never approve it. */
  staffIds: z.array(id).max(HR_PAY_STAFF_MAX, "Choose 20 people or fewer.").refine((all) => uniqueBy(all, (p) => p), "Each person can be chosen once."),
  /** Managers see the pay of the people who report to them directly. */
  managersSeePay: z.boolean(),
  employeesSeePay: z.boolean(),
  /** Pay columns may be asked for in the payroll export. */
  includeInPayrollExport: z.boolean()
});
export type HrPaySettingsInput = z.infer<typeof hrPaySettingsInputSchema>;
export const HR_DEFAULT_PAY_SETTINGS: Readonly<HrPaySettingsInput> = {
  version: 0,
  components: [
    { id: "basic", label: "Basic pay", basic: true },
    { id: "da", label: "Dearness allowance", basic: true },
    { id: "hra", label: "House rent allowance", basic: false },
    { id: "special", label: "Special allowance", basic: false }
  ],
  currency: "INR",
  minBasicPercent: HR_MIN_BASIC_PERCENT_DEFAULT,
  staffIds: [],
  managersSeePay: false,
  employeesSeePay: true,
  includeInPayrollExport: false
};
export interface HrPaySettingsView extends HrPaySettingsInput {
  staff: HrOrgPerson[];
  encryptionKeysConfigured: boolean;
  /** People who can approve pay. Below 2 the page warns: nobody approves what they prepared. */
  approvers: number;
}
/** What the signed-in person may do with pay, for the menu. */
export interface HrPayAccess {
  /** People and pay reviews. */
  people: boolean;
  /** Proposals for their own team are open, or their team's pay may be seen. */
  team: boolean;
  own: boolean;
  configure: boolean;
}
