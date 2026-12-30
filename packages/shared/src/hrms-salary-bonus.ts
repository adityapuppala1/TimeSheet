/**
 * Salary and tax, step 3: the statutory bonus of one accounting year. Under /api/hr/salary/bonus.
 * Plan: docs/superpowers/plans/2026-12-28-salary-and-tax.md, Part 3.
 *
 * The program adds up the wages of twelve approved months. People decide the percent, the minimum wages, who gets none, and whether a bonus
 * paid during the year is taken off, each with a written reason, and another person approves it. Then it is paid by the usual salary run.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";

const required = (message: string, max = 500) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const seen = z.number().int().min(1);
const month = z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/, "Choose a month.");
const amount = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount like 12000 or 12000.50.");
const DAYS_WORKED = "Enter the days worked, from 0 to 366, in whole or half days.";
const daysWorked = z.number({ error: DAYS_WORKED }).min(0, DAYS_WORKED).max(366, DAYS_WORKED).multipleOf(0.5, DAYS_WORKED);
const eachOnce = (keys: readonly string[]) => new Set(keys).size === keys.length;

/** The pay line the bonus is paid under. Its class in the set-up has to be the one for a bonus under the law. */
export const HR_SALARY_BONUS_PART = "Statutory bonus";
export const hrSalaryBonusStates = ["NEW", "READY", "SENT", "APPROVED", "DISCARDED"] as const;
export type HrSalaryBonusState = (typeof hrSalaryBonusStates)[number];
export const HR_SALARY_BONUS_STATE_LABELS: Record<HrSalaryBonusState, string> = { NEW: "Not worked out", READY: "Worked out", SENT: "Waits for approval", APPROVED: "Approved", DISCARDED: "Thrown away" };

export const hrSalaryBonusDecisionsSchema = z.strictObject({
  /** null: the least the law asks for. The most and the least come from the approved rule. */
  percent: z.string().regex(/^\d{1,2}(\.\d{1,4})?$/, "Enter a percent like 10 or 12.5.").nullable(),
  percentNote: required("Say which decision the percent rests on."),
  /** For a month, by state. Needed only where wages lie above the amount the bonus is worked out on. */
  minimumWages: z.array(z.strictObject({ state: z.string().regex(/^IN-[A-Z]{2}$/, "Choose a state."), amount })).max(40).refine((list) => eachOnce(list.map((w) => w.state)), "A state is listed twice."),
  minimumWagesNote: z.string().trim().max(500, "Keep this to 500 characters or fewer."),
  /** What the pay lines of the class "bonus under the law" paid for this year already. */
  paidDuringYear: z.strictObject({ takeOff: z.boolean(), note: required("Say why a bonus that was paid during the year is taken off or not.") }),
  people: z
    .array(
      z
        .strictObject({
          userId: z.string().min(1).max(191),
          leftOut: z.boolean(),
          /** Instead of that of the state. */
          minimumWage: amount.nullable(),
          /**
           * The days worked in the year, by a person who has looked: for whoever was paid for days that attendance has no record of.
           * The others: what attendance said when it was decided. When that changes, it has to be decided again. Decisions from before
           * 29 December 2026 have `recorded` only; a new one needs `withoutRecord` too.
           */
          days: z.strictObject({ worked: daysWorked, recorded: z.number().min(0).max(366), withoutRecord: z.number().min(0).max(366).optional(), workedOnDayOff: z.number().min(0).max(366).optional() }).nullable().optional(),
          note: required("Say why this person is treated differently.")
        })
        .refine((p) => (p.leftOut ? p.minimumWage === null && !p.days : p.minimumWage !== null || Boolean(p.days)), { path: ["leftOut"], message: "Leave the person out, or enter their minimum wage or the days they worked." })
    )
    .max(500, "No more than 500 people can be treated differently in one year.")
    .refine((list) => eachOnce(list.map((p) => p.userId.toLowerCase())), "A person is listed twice."),
  /**
   * For everybody at once, naming nobody: paid days from when attendance was switched off count as worked. Absent days while it was on are
   * not in it, and a decision about one person wins. `mark`: the attendance it rests on, from `everybody` of the view.
   */
  everybody: z.strictObject({ countUntracked: z.literal(true), mark: z.string().regex(/^[0-9a-f]{64}$/, "Load the bonus again."), note: required("Say why these days count as worked.") }).nullable().optional(),
  /** The salary run that pays it. */
  payMonth: month
}).refine((d) => d.minimumWages.length === 0 || d.minimumWagesNote !== "", { path: ["minimumWagesNote"], message: "Say where the minimum wages come from." });
export type HrSalaryBonusDecisions = z.infer<typeof hrSalaryBonusDecisionsSchema>;

/** The first month of the accounting year. */
export const hrSalaryBonusCreateSchema = z.strictObject({ firstMonth: month });
export const hrSalaryBonusDecideSchema = z.strictObject({ seen, decisions: hrSalaryBonusDecisionsSchema });
export const hrSalaryBonusSendBackSchema = z.strictObject({ seen, reason: required("Say what has to change.") });
/**
 * DUE: an amount. NONE: nothing by the rule, and `reason` says why. DAYS_UNKNOWN: they were paid for days that attendance has no record of,
 * and those could be enough for the bonus, so a person has to decide the days worked.
 */
export const hrSalaryBonusLineStates = ["DUE", "NONE", "LEFT_OUT", "DAYS_UNKNOWN", "REFUSED"] as const;
export type HrSalaryBonusLineState = (typeof hrSalaryBonusLineStates)[number];
export const hrSalaryBonusPeopleQuerySchema = z.strictObject({ q: z.string().trim().max(80).optional(), state: z.enum(hrSalaryBonusLineStates).optional(), page: z.string().regex(/^\d{1,4}$/).optional() });

/** What attendance says about the days of somebody, where it is not enough, and what a person has decided. */
export interface HrSalaryBonusDays {
  /** Days at work and on paid leave in the locked months. */
  recorded: number;
  /** Days that were paid, and that attendance has no record of. */
  withoutRecord: number;
  /** Weekly offs and holidays with a record of work. Whether they count is a question for a payroll professional. Left out when there are none. */
  workedOnDayOff?: number;
  /** Months they were paid for, and that no locked attendance has them in. Left out when there are none. */
  missingMonths?: string[];
  /** The days worked, by a person. null: not decided about them. */
  decided: number | null;
  /** The days worked by the decision for everybody, which covers them. */
  counted?: number;
  /** Attendance settles the days by now, so what a person had decided is not used. */
  notUsed?: true;
}
export interface HrSalaryBonusRow {
  id: string;
  firstMonth: string;
  lastMonth: string;
  state: HrSalaryBonusState;
  trial: boolean;
}
export interface HrSalaryBonusView extends HrSalaryBonusRow {
  seen: number;
  /** Without what is decided about the reader. */
  decisions: HrSalaryBonusDecisions | null;
  /**
   * Bonuses of the same time that were thrown away, with what had been decided, and decisions of this one that named somebody and were
   * replaced (`replacedBy` and `replacedAt`, and nothing under `discardedBy`). Without what is about the reader.
   */
  earlier?: Array<{ id: string; discardedBy: HrOrgPerson | null; discardedAt: string | null; replacedBy?: HrOrgPerson | null; replacedAt?: string | null; decidedBy: HrOrgPerson | null; decisions: HrSalaryBonusDecisions }>;
  /** Whoever entered the decisions last. */
  decidedBy?: HrOrgPerson | null;
  /** The names of now of everybody in the decisions, and in those of `earlier`. Never the reader's. */
  named?: Array<{ userId: string; name: string }>;
  startedBy: HrOrgPerson | null;
  sentBy: HrOrgPerson | null;
  approvedBy: HrOrgPerson | null;
  approvedAt: string | null;
  counts: Record<HrSalaryBonusLineState, number>;
  /** Everybody whose days worked attendance can't tell, decided or not, by name. Without the reader, who is in `counts` all the same. */
  days?: Array<HrSalaryBonusDays & { userId: string; name: string }>;
  /**
   * The decision for everybody about days from when attendance was switched off. null: it would change nothing. `waiting`: people it would
   * settle, `covers`: people it does. Both with the reader, and `you` says that they are one of them.
   */
  everybody?: { mark: string; waiting: number; covers: number; you: boolean } | null;
  /** Nobody who prepares salary now can decide the days that are still open: why, and what helps. */
  thirdNeeded?: string | null;
  /** null: not worked out. */
  totals: { bonus: string; paidDuringYear: string; toPay: string } | null;
  /** Why it has to be worked out again, or null. */
  stopped: string | null;
  sentBackReason: string;
  blockers: string[];
  approveBarred: string | null;
  /** For somebody who prepares and can't decide, or throw it away, because something is decided about themselves: why. */
  decideBarred?: string | null;
  notChecked: string | null;
  /** Of an approved one, when the professional's approval has ended since. */
  approvalEnded?: string | null;
  rules: Array<{ id: string; title: string; reference: string; address: string }>;
  can: { decide: boolean; calculate: boolean; send: boolean; approve: boolean; sendBack: boolean; discard: boolean };
}
/** One person. The reader's own line has `own` and nothing else. */
export interface HrSalaryBonusPerson {
  userId: string;
  name: string;
  employeeCode: string | null;
  own: boolean;
  state: HrSalaryBonusLineState;
  /** Why it could not be worked out, why nothing is due, or why they are left out. */
  reason: string | null;
  /** Only where attendance can't tell the days worked, or a person has decided them. */
  days?: HrSalaryBonusDays | null;
  daysWorked: string | null;
  /** Wages for a whole month, and what was earned of them. */
  months: Array<{ month: string; wages: string; earned: string }>;
  bonus: string | null;
  paidDuringYear: string | null;
  toPay: string | null;
  steps: Array<{ label: string; how: string; amount: string }>;
}
