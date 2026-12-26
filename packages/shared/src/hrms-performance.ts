/**
 * HRMS programme phase 6, Performance: rating scales, competencies, cycles, goal sheets, check-ins, reviews, peer feedback,
 * calibration, results and improvement plans. Served under /api/hr/performance/*.
 * Plan: docs/superpowers/plans/2026-12-25-hrms-performance.md.
 *
 * An ENTRY is one person in one cycle: their goal sheet, reviews and result hang on it. The word never appears on screen.
 * Ratings are whole numbers from 1 (lowest) to the number of levels in the cycle's scale.
 */
import { z } from "zod";
import type { EmploymentTypeKey } from "./hrms.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";

const id = z.string().min(1).max(191);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
/** Ids of settings items and goals: made by the browser for a new one, never changed afterwards. */
const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const version = z.number().int().min(0);
const reason = required("Give a reason.", 500);
const percent = (message: string) => z.number(message).int(message).min(0, message).max(100, message);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");
const sum = (all: readonly number[]) => all.reduce((a, b) => a + b, 0);

/* ---------- Settings (saved by a super admin) ---------- */

export const HR_PERF_LEVELS = { min: 3, max: 7 } as const;
const rating = z.number("Choose a rating.").int("Choose a rating.").min(1, "Choose a rating.").max(HR_PERF_LEVELS.max, "Choose a rating.");

export const hrPerfScaleSchema = z
  .strictObject({
    id: itemId,
    name: required("Name the rating scale.", 60),
    archived: z.boolean(),
    /** Lowest first. A level's rating is its place in the list, from 1. */
    levels: z
      .array(z.strictObject({ label: required("Name the level.", 40), description: optional(200) }))
      .min(HR_PERF_LEVELS.min, "Use at least 3 levels.")
      .max(HR_PERF_LEVELS.max, "Use 7 levels or fewer.")
      .refine((all) => uniqueBy(all, (l) => nameKey(l.label)), "Each level needs its own name."),
    /** Expected share of people per level, in percent. For reference in calibration only: it never limits or changes a rating. null = no guide. */
    guide: z.array(percent("Enter 0 to 100.")).nullable()
  })
  .refine((s) => s.guide === null || (s.guide.length === s.levels.length && sum(s.guide) === 100), { path: ["guide"], message: "The guide must add up to 100%." });
export type HrPerfScale = z.infer<typeof hrPerfScaleSchema>;

export const hrPerfCompetencySchema = z.strictObject({
  id: itemId,
  name: required("Name the competency.", 80),
  description: optional(500),
  archived: z.boolean(),
  /** Empty = everyone, with or without a grade. */
  gradeIds: z.array(id).max(50).refine((all) => uniqueBy(all, (g) => g), "Each grade can be chosen once.")
});
export type HrPerfCompetency = z.infer<typeof hrPerfCompetencySchema>;

export const HR_PERF_MAX_COMPETENCIES = 60;
/** One person is rated on this many at most. */
export const HR_PERF_MAX_COMPETENCIES_PER_PERSON = 15;

export const hrPerfSettingsInputSchema = z.strictObject({
  /** The version the form was loaded with: a save over somebody else's is 409 HR_PERF_SETTINGS_CHANGED. */
  version,
  scales: z
    .array(hrPerfScaleSchema)
    .min(1)
    .max(10, "Use 10 rating scales or fewer.")
    .refine((all) => uniqueBy(all, (s) => s.id) && uniqueBy(all, (s) => nameKey(s.name)), "Each rating scale needs its own name.")
    .refine((all) => all.some((s) => !s.archived), "Keep at least one rating scale in use."),
  competencies: z
    .array(hrPerfCompetencySchema)
    .max(HR_PERF_MAX_COMPETENCIES, `Use ${HR_PERF_MAX_COMPETENCIES} competencies or fewer.`)
    .refine((all) => uniqueBy(all, (c) => c.id) && uniqueBy(all, (c) => nameKey(c.name)), "Each competency needs its own name."),
  /** Suggested in the goal form. A goal stores the text. */
  goalCategories: z.array(required("Enter a name.", 40)).max(20, "Use 20 categories or fewer.").refine((all) => uniqueBy(all, nameKey), "Each category can be listed once."),
  /** Weight of goals in a new cycle; competencies get the rest. */
  defaultGoalsWeight: percent("Enter 0 to 100."),
  reminders: z.strictObject({
    enabled: z.boolean(),
    /** Days before a due date for the first reminder. 0 = only on the day. */
    daysBefore: z.number().int().min(0, "Enter 0 to 30 days.").max(30, "Enter 0 to 30 days.")
  }),
  /** People with hr:view may read single reviews and ratings after publishing. Off: hr:config only. */
  hrReadsPublished: z.boolean()
});
export type HrPerfSettingsInput = z.infer<typeof hrPerfSettingsInputSchema>;

export interface HrPerfSettingsView extends HrPerfSettingsInput {
  grades: HrNamed[];
  /** The plan includes peer feedback, calibration and improvement plans. */
  advanced: boolean;
}

/** Used until somebody saves, so a small company can start without opening the settings. */
export const HR_PERF_DEFAULT_SETTINGS: HrPerfSettingsInput = {
  version: 0,
  scales: [
    {
      id: "five",
      name: "1 to 5",
      archived: false,
      levels: [
        { label: "Far below", description: "Most of what was agreed was not done." },
        { label: "Below", description: "Some of what was agreed was not done." },
        { label: "Meets", description: "Did what was agreed." },
        { label: "Above", description: "Did more than was agreed." },
        { label: "Far above", description: "Did much more than was agreed, all the way through." }
      ],
      guide: [5, 10, 50, 25, 10]
    }
  ],
  competencies: [
    { id: "problem-solving", name: "Problem solving", description: "", archived: false, gradeIds: [] },
    { id: "communication", name: "Communication", description: "", archived: false, gradeIds: [] },
    { id: "teamwork", name: "Teamwork", description: "", archived: false, gradeIds: [] }
  ],
  goalCategories: ["Delivery", "Quality", "People", "Learning"],
  defaultGoalsWeight: 70,
  reminders: { enabled: true, daysBefore: 7 },
  hrReadsPublished: false
};

/** The competencies one person is rated on, in the settings' order: those for everyone, and those for their grade. */
export function hrPerfCompetenciesFor(all: readonly HrPerfCompetency[], gradeId: string | null): HrPerfCompetency[] {
  return all.filter((c) => !c.archived && (c.gradeIds.length === 0 || (gradeId !== null && c.gradeIds.includes(gradeId)))).slice(0, HR_PERF_MAX_COMPETENCIES_PER_PERSON);
}

/* ---------- Cycles ---------- */

export const hrPerfCycleStatuses = ["DRAFT", "OPEN", "CLOSED"] as const;
export type HrPerfCycleStatus = (typeof hrPerfCycleStatuses)[number];
export const HR_PERF_CYCLE_STATUS_LABELS: Record<HrPerfCycleStatus, string> = { DRAFT: "Draft", OPEN: "Open", CLOSED: "Closed" };

export const hrPerfSteps = ["GOALS", "SELF", "PEER", "REVIEW", "CALIBRATION"] as const;
export type HrPerfStep = (typeof hrPerfSteps)[number];
export const HR_PERF_STEP_LABELS: Record<HrPerfStep, string> = {
  GOALS: "Goals",
  SELF: "Self review",
  PEER: "Peer feedback",
  REVIEW: "Manager review",
  CALIBRATION: "Calibration"
};

/** A step opens by itself on `startsOn`. `dueOn` drives reminders and "overdue"; only anonymous peer feedback stops there. */
const dates = z.strictObject({ startsOn: day, dueOn: day }).refine((d) => d.dueOn >= d.startsOn, { path: ["dueOn"], message: "The due date is before the start." });
export type HrPerfStepDates = z.infer<typeof dates>;
const phases = z.strictObject({
  /** null = the step is off. */
  GOALS: dates.nullable(),
  SELF: dates.nullable(),
  PEER: dates.nullable(),
  REVIEW: dates,
  CALIBRATION: dates.nullable()
});
export type HrPerfPhases = z.infer<typeof phases>;

type Issue = { path: (string | number)[]; message: string };
function phaseIssues(p: HrPerfPhases, publishOn: string): Issue[] {
  const issues: Issue[] = [];
  const late = (step: "GOALS" | "SELF" | "PEER", message: string) => {
    const at = p[step];
    if (at && at.dueOn > p.REVIEW.dueOn) issues.push({ path: ["phases", step, "dueOn"], message });
  };
  late("GOALS", "Goals must be due before the manager reviews are.");
  late("SELF", "Self reviews must be due before the manager reviews are.");
  // Strictly before: the reviewer needs time to read it, and anonymous feedback is only shown after its due date.
  if (p.PEER && p.PEER.dueOn >= p.REVIEW.dueOn) issues.push({ path: ["phases", "PEER", "dueOn"], message: "Peer feedback must be due before the manager reviews are." });
  if (p.CALIBRATION && p.CALIBRATION.dueOn < p.REVIEW.dueOn) issues.push({ path: ["phases", "CALIBRATION", "dueOn"], message: "Calibration must end after the manager reviews are due." });
  if (publishOn < (p.CALIBRATION?.dueOn ?? p.REVIEW.dueOn)) issues.push({ path: ["publishOn"], message: "Choose a publishing date after the last step." });
  return issues;
}

/** Below 3, "anonymous" would not be true. */
export const HR_PERF_PEER_MIN = { min: 3, max: 10, default: 3 } as const;
export const hrPerfPeerSchema = z.strictObject({
  anonymous: z.boolean(),
  /** Anonymous only: with fewer answers than this, nobody is ever shown any of them. */
  minimum: z.number().int().min(HR_PERF_PEER_MIN.min, "Use 3 to 10 people.").max(HR_PERF_PEER_MIN.max, "Use 3 to 10 people."),
  /** The person also reads it, with their published result. Peers are told before they write. */
  sharedWithPerson: z.boolean()
});
export type HrPerfPeerRules = z.infer<typeof hrPerfPeerSchema>;

const employmentTypes = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];
export const HR_PERF_MAX_PEOPLE = 5000;
export const hrPerfAudienceSchema = z.strictObject({
  /** Empty = the whole company. A department brings its sub-departments. */
  departmentIds: z.array(id).max(200),
  /** People without an employment type are always included. */
  employmentTypes: z.array(z.enum(employmentTypes)).min(1, "Choose at least one employment type."),
  /** Leaves out people who joined after this day. null = everyone. */
  joinedBy: day.nullable(),
  excludeIds: z.array(id).max(500, "Leave out up to 500 people by name.")
});
export type HrPerfAudience = z.infer<typeof hrPerfAudienceSchema>;

export const hrPerfReviewerSchema = z.strictObject({ personId: id, reviewerId: id }).refine((r) => r.personId !== r.reviewerId, { path: ["reviewerId"], message: "Nobody can review themselves." });

export const hrPerfCycleInputSchema = z
  .strictObject({
    name: required("Name the cycle.", 80),
    periodStart: day,
    periodEnd: day,
    audience: hrPerfAudienceSchema,
    /** Instead of the person's manager, for example for somebody who has none. */
    reviewers: z.array(hrPerfReviewerSchema).max(500).refine((all) => uniqueBy(all, (r) => r.personId), "Choose one reviewer for each person."),
    scaleId: itemId,
    goalsWeight: percent("Enter 0 to 100."),
    competenciesWeight: percent("Enter 0 to 100."),
    phases,
    /** null while the PEER step is off. */
    peer: hrPerfPeerSchema.nullable(),
    /** The planned day, shown to people. HR publishes by hand. */
    publishOn: day
  })
  .superRefine((c, ctx) => {
    const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    if (c.periodEnd <= c.periodStart) add(["periodEnd"], "The end is before the start.");
    if (c.goalsWeight + c.competenciesWeight !== 100) add(["competenciesWeight"], "The two weights must add up to 100%.");
    if ((c.phases.GOALS === null) !== (c.goalsWeight === 0)) add(["phases", "GOALS"], c.goalsWeight === 0 ? "Switch the goals step off, or give goals a weight." : "Goals count towards the score, so the goals step must be on.");
    if ((c.phases.PEER === null) !== (c.peer === null)) add(["peer"], "Choose how peer feedback works.");
    for (const issue of phaseIssues(c.phases, c.publishOn)) add(issue.path, issue.message);
  });
export type HrPerfCycleInput = z.infer<typeof hrPerfCycleInputSchema>;

export const hrPerfCycleSaveSchema = z.strictObject({ version, cycle: hrPerfCycleInputSchema });
export type HrPerfCycleSaveInput = z.infer<typeof hrPerfCycleSaveSchema>;

/** The only things that can change once a cycle is open. A step cannot be switched on or off. */
export const hrPerfCycleDatesSchema = z
  .strictObject({ version, name: required("Name the cycle.", 80), phases, publishOn: day })
  .superRefine((c, ctx) => {
    for (const issue of phaseIssues(c.phases, c.publishOn)) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  });
export type HrPerfCycleDatesInput = z.infer<typeof hrPerfCycleDatesSchema>;

/** `people` is the number shown in the preview: another number now is 409 HR_PERF_CHANGED, so HR never opens for a list they did not see. */
export const hrPerfCycleOpenSchema = z.strictObject({ version, people: z.number().int().min(1, "Nobody is included yet.").max(HR_PERF_MAX_PEOPLE) });

const addDays = (from: string, days: number) => new Date(Date.parse(`${from}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Pure: the cycle a new one starts from, so that name, period and dates are right for most companies without a change. */
export function hrPerfCycleDefaults(today: string, settings: Pick<HrPerfSettingsInput, "scales" | "competencies" | "defaultGoalsWeight">): HrPerfCycleInput {
  let year = Number(today.slice(0, 4));
  let half: 1 | 2 = today.slice(5, 7) <= "06" ? 1 : 2;
  const endOf = () => (half === 1 ? `${year}-06-30` : `${year}-12-31`);
  // Less than 90 days left: people are planning the next half already.
  if (addDays(today, 90) > endOf()) {
    if (half === 2) year += 1;
    half = half === 1 ? 2 : 1;
  }
  const periodStart = half === 1 ? `${year}-01-01` : `${year}-07-01`;
  const periodEnd = endOf();
  const goalsWeight = settings.competencies.some((c) => !c.archived) ? settings.defaultGoalsWeight : 100;
  const first = today > periodStart ? today : periodStart;
  return {
    name: `H${half} ${year}`,
    periodStart,
    periodEnd,
    audience: { departmentIds: [], employmentTypes: [...employmentTypes], joinedBy: addDays(periodEnd, -90), excludeIds: [] },
    reviewers: [],
    scaleId: settings.scales.find((s) => !s.archived)?.id ?? "",
    goalsWeight,
    competenciesWeight: 100 - goalsWeight,
    phases: {
      GOALS: goalsWeight === 0 ? null : { startsOn: first, dueOn: addDays(first, 14) },
      SELF: { startsOn: addDays(periodEnd, -14), dueOn: periodEnd },
      PEER: null,
      REVIEW: { startsOn: addDays(periodEnd, 1), dueOn: addDays(periodEnd, 15) },
      CALIBRATION: null
    },
    peer: null,
    publishOn: addDays(periodEnd, 22)
  };
}

export interface HrPerfCycleOptions {
  /** hrPerfCycleDefaults for today. */
  defaults: HrPerfCycleInput;
  scales: HrPerfScale[];
  competencies: HrPerfCompetency[];
  departments: HrNamed[];
  advanced: boolean;
}

export interface HrPerfCyclePreview {
  /** Included, each with a reviewer. */
  people: number;
  /** Would be included, but have no active manager and no named reviewer: left out unless one is named. At most 200. */
  noReviewer: HrOrgPerson[];
  noReviewerTotal: number;
  /** Included, but no competency applies to them: goals make up the whole score. */
  noCompetencies: number;
  /** Included, and already in another open cycle with an overlapping period. */
  inAnotherCycle: number;
  /** Largest first, at most 50. */
  reviewers: Array<{ reviewer: HrOrgPerson; people: number }>;
}

export interface HrPerfCycleRow {
  id: string;
  name: string;
  periodStart: string;
  periodEnd: string;
  status: HrPerfCycleStatus;
  people: number;
  published: number;
  publishOn: string;
}
export interface HrPerfCycleList {
  items: HrPerfCycleRow[];
  total: number;
  page: number;
  canCreate: boolean;
}
export const HR_PERF_PAGE_SIZE = 50;

export interface HrPerfStepProgress {
  step: "GOALS" | "SELF" | "PEER" | "REVIEW";
  /** GOALS: approved, or left out of the score. PEER: answers received, across the whole cycle; null in an anonymous round (D13). */
  done: number | null;
  total: number;
  /** Past the due date. Leavers and people left out do not count. */
  overdue: number;
  /**
   * The caller may send this step's reminder now. False without hr:manage, while the module is off, before the step starts, when nobody
   * is left to remind and once it was sent today. An anonymous peer round counts everybody who was asked, so this never says who answered.
   */
  canRemind: boolean;
}

export interface HrPerfCycleView extends HrPerfCycleRow {
  version: number;
  /** As saved. Once open, the phases and name are the current ones; the rest is as it was on opening. */
  cycle: HrPerfCycleInput;
  /** Frozen on opening; before that, the settings now. */
  scale: HrPerfScale;
  competencies: HrPerfCompetency[];
  progress: HrPerfStepProgress[];
  /** People HR has to look at: the reviewer has left, or the person has a new manager. */
  attention: { reviewerLeft: number; managerChanged: number };
  /** Who `cycle.audience.excludeIds` and `cycle.reviewers` (person and reviewer) are, by name. null for a caller who may not edit cycles. */
  names: HrNamed[] | null;
  /** null when calibration is off. */
  calibration: { locked: number; waiting: number } | null;
  /** Could be published now, and could not. Sent back with the publish call. */
  publish: { ready: number; missing: number };
  openedAt: string | null;
  closedAt: string | null;
  can: { edit: boolean; editDates: boolean; remove: boolean; open: boolean; addPeople: boolean; handOver: boolean; remind: boolean; calibrate: boolean; publish: boolean; close: boolean; exportProgress: boolean; exportRatings: boolean };
}

export const hrPerfAddPeopleSchema = z.strictObject({ people: z.array(z.strictObject({ personId: id, reviewerId: id.nullable() })).min(1, "Choose at least one person.").max(200, "Add up to 200 people at a time.") });
/** Hands entries to another reviewer. `reviewerId` null = the person's manager now. All or none. */
export const hrPerfHandOverSchema = z.strictObject({ items: z.array(z.strictObject({ entryId: id, version, reviewerId: id.nullable() })).min(1).max(200, "Hand over up to 200 people at a time.") });
export type HrPerfHandOverInput = z.infer<typeof hrPerfHandOverSchema>;
export const hrPerfRemindSchema = z.strictObject({ step: z.enum(["GOALS", "SELF", "PEER", "REVIEW"]) });
/**
 * Finish calibration, and publish: the counts on screen. Others now are 409 HR_PERF_CHANGED.
 * Publish: `ready` and `missing` of HrPerfCycleView.publish. Finish calibration: `ready` = rows of HrPerfCalibrationView that are not
 * locked, `missing` = its `waiting`. The caller's own entry is in neither.
 */
export const hrPerfCountsSchema = z.strictObject({ ready: z.number().int().min(1, "Nobody is ready yet."), missing: z.number().int().min(0) });
export type HrPerfCountsInput = z.infer<typeof hrPerfCountsSchema>;
export const hrPerfReasonSchema = z.strictObject({ reason });
export const hrPerfCloseSchema = z.strictObject({ version, /** Entries without a published result, as shown. */ unfinished: z.number().int().min(0) });

/* ---------- Goal sheets ---------- */

export const HR_PERF_MAX_GOALS = 12;
export const hrPerfGoalLinkKinds = ["GOAL", "PROJECT"] as const;
export type HrPerfGoalLinkKind = (typeof hrPerfGoalLinkKinds)[number];

/** A draft may have gaps: hrPerfGoalProblems says what is missing before it can be sent. */
export const hrPerfGoalSchema = z.strictObject({
  id: itemId,
  title: optional(200),
  description: optional(1000),
  category: optional(40),
  weight: percent("Enter 0 to 100."),
  /** How it is measured and the target, in one sentence: "From 420 ms to 250 ms". */
  measure: optional(300),
  dueOn: day.nullable(),
  link: z.strictObject({ kind: z.enum(hrPerfGoalLinkKinds), id }).nullable()
});
export type HrPerfGoal = z.infer<typeof hrPerfGoalSchema>;
const goals = z.array(hrPerfGoalSchema).max(HR_PERF_MAX_GOALS, `Use ${HR_PERF_MAX_GOALS} goals or fewer.`).refine((all) => uniqueBy(all, (g) => g.id));

export const hrPerfGoalsSaveSchema = z.strictObject({ version, goals });
export type HrPerfGoalsSaveInput = z.infer<typeof hrPerfGoalsSaveSchema>;
/** Submit, withdraw and every other action without a body of its own. */
export const hrPerfVersionSchema = z.strictObject({ version });

/** Something to fix before sending. `path` is "goals.<goal id>.<field>", "competencies.<id>" or a field name. */
export interface HrPerfProblem {
  path: string;
  message: string;
}

/** Pure, for the browser and the server: empty means the sheet can be sent. */
export function hrPerfGoalProblems(all: readonly HrPerfGoal[], period: { start: string; end: string }): HrPerfProblem[] {
  if (all.length === 0) return [{ path: "goals", message: "Add at least one goal." }];
  const problems = all.flatMap((g) => {
    const at = (field: string, message: string) => ({ path: `goals.${g.id}.${field}`, message });
    return [
      ...(g.title.trim() === "" ? [at("title", "Name the goal.")] : []),
      ...(g.measure.trim() === "" ? [at("measure", "Say how this goal is measured.")] : []),
      ...(g.weight < 1 ? [at("weight", "Give this goal a weight.")] : []),
      ...(g.dueOn === null ? [at("dueOn", "Choose a due date.")] : []),
      ...(g.dueOn !== null && (g.dueOn < period.start || g.dueOn > period.end) ? [at("dueOn", "Choose a date inside the period.")] : [])
    ];
  });
  const total = sum(all.map((g) => g.weight));
  return total === 100 ? problems : [...problems, { path: "goals", message: `The weights add up to ${total}%. They must add up to 100%.` }];
}

const decision = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ ...shape, decision: z.enum(["APPROVE", "RETURN"]), note: optional(500) });
const noteWhenReturned = { path: ["note"], message: "Say what should change." };
export const hrPerfGoalsDecisionSchema = decision({ version }).refine((d) => d.decision === "APPROVE" || d.note !== "", noteWhenReturned);
export type HrPerfGoalsDecisionInput = z.infer<typeof hrPerfGoalsDecisionSchema>;

/** A change to approved goals: the whole list as it should become. The approved goals stay in force until it is approved. */
export const hrPerfGoalChangeSchema = z.strictObject({ version, goals, reason });
export type HrPerfGoalChangeInput = z.infer<typeof hrPerfGoalChangeSchema>;
/** `version` is the sheet's: a change is never approved against goals the manager did not see. */
export const hrPerfGoalChangeDecisionSchema = decision({ version }).refine((d) => d.decision === "APPROVE" || d.note !== "", noteWhenReturned);

export const hrPerfSheetStatuses = ["DRAFT", "SUBMITTED", "RETURNED", "APPROVED"] as const;
export type HrPerfSheetStatus = (typeof hrPerfSheetStatuses)[number];
export const HR_PERF_SHEET_STATUS_LABELS: Record<HrPerfSheetStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Waiting for the manager",
  RETURNED: "Sent back",
  APPROVED: "Approved"
};

export const hrPerfCheckInStatuses = ["ON_TRACK", "AT_RISK", "OFF_TRACK"] as const;
export type HrPerfCheckInStatus = (typeof hrPerfCheckInStatuses)[number];
export const HR_PERF_CHECK_IN_LABELS: Record<HrPerfCheckInStatus, string> = { ON_TRACK: "On track", AT_RISK: "At risk", OFF_TRACK: "Off track" };
export const hrPerfCheckInSchema = z.strictObject({
  goalId: itemId,
  progress: percent("Enter 0 to 100."),
  status: z.enum(hrPerfCheckInStatuses, "Choose a status."),
  comment: optional(1000)
});
export type HrPerfCheckInInput = z.infer<typeof hrPerfCheckInSchema>;

export interface HrPerfCheckInView {
  id: string;
  goalId: string;
  at: string;
  by: HrOrgPerson | null;
  progress: number;
  status: HrPerfCheckInStatus;
  comment: string;
}
export interface HrPerfGoalView extends HrPerfGoal {
  /** What `link` points at. `progress` and `owner` (a name) only for a company goal that has one. null when it was deleted. */
  linked: { kind: HrPerfGoalLinkKind; id: string; name: string; progress: number | null; owner: string | null } | null;
  /** Newest first, at most 20. The first one is where the goal stands. */
  checkIns: HrPerfCheckInView[];
}
export interface HrPerfGoalChangeView {
  id: string;
  status: "PENDING" | "APPROVED" | "RETURNED" | "WITHDRAWN";
  reason: string;
  before: HrPerfGoal[];
  after: HrPerfGoal[];
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: HrOrgPerson | null;
  note: string;
}
export interface HrPerfSheetView {
  status: HrPerfSheetStatus;
  version: number;
  goals: HrPerfGoalView[];
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: HrOrgPerson | null;
  /** Why it was sent back or reopened. "" otherwise. */
  note: string;
  /** Newest first. At most one is PENDING. */
  changes: HrPerfGoalChangeView[];
}
/** Company goals in use, and projects the caller belongs to. */
export interface HrPerfLinkOptions {
  items: Array<{ kind: HrPerfGoalLinkKind; id: string; name: string }>;
}

/* ---------- Reviews ---------- */

const goalRatings = z
  .array(z.strictObject({ goalId: itemId, rating: rating.nullable(), comment: optional(2000) }))
  .max(HR_PERF_MAX_GOALS)
  .refine((all) => uniqueBy(all, (g) => g.goalId));
const competencyRatings = z
  .array(z.strictObject({ competencyId: itemId, rating: rating.nullable() }))
  .max(HR_PERF_MAX_COMPETENCIES_PER_PERSON)
  .refine((all) => uniqueBy(all, (c) => c.competencyId));

/** Self review. `comment` per goal is what was achieved. */
export const hrPerfSelfContentSchema = z.strictObject({ goals: goalRatings, competencies: competencyRatings, highlights: optional(4000), support: optional(4000) });
export type HrPerfSelfContent = z.infer<typeof hrPerfSelfContentSchema>;
export const hrPerfReviewContentSchema = z.strictObject({
  goals: goalRatings,
  competencies: competencyRatings,
  strengths: optional(4000),
  improvements: optional(4000),
  development: optional(4000),
  /** Read by the reviewer and hr:config only, before and after publishing. The person never sees that it exists. */
  promotion: z.strictObject({ suggested: z.boolean(), note: optional(1000) })
});
export type HrPerfReviewContent = z.infer<typeof hrPerfReviewContentSchema>;

/** Draft saves. The answer is HrPerfSaved, never the whole page. */
export const hrPerfSelfSaveSchema = z.strictObject({ version, content: hrPerfSelfContentSchema });
export const hrPerfReviewSaveSchema = z.strictObject({ version, content: hrPerfReviewContentSchema });
export interface HrPerfSaved {
  version: number;
  savedAt: string;
}
/** The browser waits this long after the last key, and has at most one save on its way. */
export const HR_PERF_AUTOSAVE_MS = 1500;

/** What has to be rated: the approved goals and the person's competencies. */
export interface HrPerfRatedItems {
  goals: ReadonlyArray<{ id: string; title: string }>;
  competencies: ReadonlyArray<{ id: string; name: string }>;
}
function ratingProblems(content: Pick<HrPerfSelfContent, "goals" | "competencies">, items: HrPerfRatedItems, comment: string): HrPerfProblem[] {
  const byGoal = new Map(content.goals.map((g) => [g.goalId, g]));
  const byCompetency = new Map(content.competencies.map((c) => [c.competencyId, c.rating]));
  return [
    ...items.goals.flatMap((g) => {
      const given = byGoal.get(g.id);
      return [
        ...(given?.rating == null ? [{ path: `goals.${g.id}.rating`, message: `Rate “${g.title}”.` }] : []),
        ...(!given || given.comment.trim() === "" ? [{ path: `goals.${g.id}.comment`, message: `${comment} “${g.title}”.` }] : [])
      ];
    }),
    ...items.competencies.flatMap((c) => (byCompetency.get(c.id) == null ? [{ path: `competencies.${c.id}`, message: `Rate “${c.name}”.` }] : []))
  ];
}
/** Pure, for the browser and the server: empty means it can be submitted. */
export function hrPerfSelfProblems(content: HrPerfSelfContent, items: HrPerfRatedItems): HrPerfProblem[] {
  return ratingProblems(content, items, "Say what you achieved for");
}
export function hrPerfReviewProblems(content: HrPerfReviewContent, items: HrPerfRatedItems): HrPerfProblem[] {
  return [
    ...ratingProblems(content, items, "Give the reason for your rating of"),
    ...(content.strengths.trim() === "" ? [{ path: "strengths", message: "Write what this person does well." }] : []),
    ...(content.improvements.trim() === "" ? [{ path: "improvements", message: "Write what to improve." }] : [])
  ];
}

export interface HrPerfScoreInput {
  goalsWeight: number;
  competenciesWeight: number;
  goals: ReadonlyArray<{ weight: number; rating: number | null }>;
  competencies: ReadonlyArray<{ rating: number | null }>;
}
export interface HrPerfScore {
  /** Two decimals. null when there is nothing rated in that part. */
  goals: number | null;
  competencies: number | null;
  overall: number | null;
  /** The level the overall score rounds to, a half going up: 3.50 is a 4. */
  rating: number | null;
  /** Everything is rated. Until then the numbers are "so far" and are never stored. */
  complete: boolean;
}

/**
 * The one calculation of an overall score, in the browser while the manager types and on the server when they submit.
 * Goals count by their weight, competencies equally. A part with nothing to rate leaves its weight to the other part. Whole-number
 * arithmetic to the end, so both sides round 3.865 the same way. Work facts and peer feedback are not inputs, by design.
 */
export function hrPerfScore(input: HrPerfScoreInput): HrPerfScore {
  const ratedGoals = input.goals.filter((g): g is { weight: number; rating: number } => g.rating !== null && g.weight > 0);
  const ratedSkills = input.competencies.flatMap((c) => (c.rating === null ? [] : [c.rating]));
  const g = { top: sum(ratedGoals.map((x) => x.weight * x.rating)), bottom: sum(ratedGoals.map((x) => x.weight)) };
  const c = { top: sum(ratedSkills), bottom: ratedSkills.length };
  const hundredths = (top: number, bottom: number) => Math.floor((200 * top + bottom) / (2 * bottom));
  const goalsWeight = g.bottom > 0 ? input.goalsWeight : 0;
  const skillsWeight = c.bottom > 0 ? input.competenciesWeight : 0;
  const total = goalsWeight + skillsWeight;
  const overall = total === 0 ? null : hundredths(goalsWeight * g.top * (c.bottom || 1) + skillsWeight * c.top * (g.bottom || 1), total * (g.bottom || 1) * (c.bottom || 1));
  return {
    goals: g.bottom === 0 ? null : hundredths(g.top, g.bottom) / 100,
    competencies: c.bottom === 0 ? null : hundredths(c.top, c.bottom) / 100,
    overall: overall === null ? null : overall / 100,
    // From the score as shown, so nobody sees "3.50" beside a 3.
    rating: overall === null ? null : Math.floor((overall + 50) / 100),
    complete:
      overall !== null &&
      (input.goalsWeight === 0 || input.goals.every((x) => x.rating !== null)) &&
      (input.competenciesWeight === 0 || input.competencies.every((x) => x.rating !== null))
  };
}

/** Counts for the cycle's period. For context only: nothing here is an input of the score. */
export interface HrPerfWorkFacts {
  ticketsClosed: number;
  /** Percent of closed tickets that had a date. null when none had one. */
  onTimeRate: number | null;
  approvedHours: number;
}

export interface HrPerfSelfView {
  status: "DRAFT" | "SUBMITTED";
  version: number;
  submittedAt: string | null;
  content: HrPerfSelfContent;
}
export interface HrPerfReviewView {
  status: "DRAFT" | "SUBMITTED";
  version: number;
  submittedAt: string | null;
  by: HrOrgPerson | null;
  /** `promotion` is null for the person, always. */
  content: Omit<HrPerfReviewContent, "promotion"> & { promotion: HrPerfReviewContent["promotion"] | null };
  /** Stored when it was submitted. null while a draft: the browser works it out as they type. */
  score: HrPerfScore | null;
  /** Why HR returned it. "" otherwise, and always "" for the person. */
  returnedNote: string;
}

/** The person's own result. null in every view until it is published to them. */
export interface HrPerfResult {
  finalRating: number;
  finalLabel: string;
  publishedAt: string;
  /** The final rating is not the one the score gives. The person is told that it was changed in calibration, not by whom or why. */
  adjusted: boolean;
  acknowledgedAt: string | null;
  acknowledgementComment: string;
}
/** It means "I have read this", not "I agree". */
export const hrPerfAcknowledgeSchema = z.strictObject({
  /** `result.publishedAt` of the view the person read: 409 HR_PERF_CHANGED when a newer result was published. */
  publishedAt: z.iso.datetime(),
  comment: optional(2000).default("")
});
export type HrPerfAcknowledgeInput = z.input<typeof hrPerfAcknowledgeSchema>;

export const hrPerfReopenParts = ["GOALS", "SELF", "REVIEW"] as const;
export type HrPerfReopenPart = (typeof hrPerfReopenParts)[number];
export const hrPerfReopenSchema = z.strictObject({ version, part: z.enum(hrPerfReopenParts), reason });
export type HrPerfReopenInput = z.infer<typeof hrPerfReopenSchema>;
/** Leave out of the cycle, leave goals out of the score, take a published result back. */
export const hrPerfEntryReasonSchema = z.strictObject({ version, reason });

/* ---------- One person in a cycle ---------- */

export const hrPerfEntryStates = ["ACTIVE", "LEFT_OUT", "PUBLISHED", "ACKNOWLEDGED", "NOT_FINISHED"] as const;
/** NOT_FINISHED: the cycle was closed before a result was published. */
export type HrPerfEntryState = (typeof hrPerfEntryStates)[number];
export const HR_PERF_ENTRY_STATE_LABELS: Record<HrPerfEntryState, string> = {
  ACTIVE: "In progress",
  LEFT_OUT: "Left out",
  PUBLISHED: "Published",
  ACKNOWLEDGED: "Read by the person",
  NOT_FINISHED: "Not finished"
};

/** Lists for the reviewer and for HR. Never a rating, a score or a text. */
export interface HrPerfEntryRow {
  id: string;
  /** 0 on the caller's own row, as in HrPerfEntryView. */
  version: number;
  person: HrOrgPerson;
  designation: string | null;
  department: string | null;
  reviewer: HrOrgPerson | null;
  cycle: { id: string; name: string };
  state: HrPerfEntryState;
  /** null when the step is off, or goals were left out for this person. */
  goals: HrPerfSheetStatus | null;
  goalChangeWaiting: boolean;
  self: "NONE" | "DRAFT" | "SUBMITTED" | null;
  review: "NONE" | "DRAFT" | "SUBMITTED";
  /** Steps past their due date, for this person. */
  overdue: HrPerfStep[];
  /** For hr:config: the person's manager now, when that is not the reviewer and nobody else was named on purpose. */
  managerNow: HrOrgPerson | null;
  /** False on the caller's own row, on a finished one and in the reviewer's own list. Reminders go by step: HrPerfStepProgress.canRemind. */
  can: { handOver: boolean };
}
export interface HrPerfEntryList {
  items: HrPerfEntryRow[];
  total: number;
  page: number;
}
export const hrPerfEntryFilters = ["ALL", "OVERDUE", "ATTENTION", "GOALS_WAITING", "REVIEW_WAITING", "READY", "PUBLISHED", "LEFT_OUT"] as const;
export type HrPerfEntryFilter = (typeof hrPerfEntryFilters)[number];

export const hrPerfHrActions = ["LEFT_OUT", "GOALS_LEFT_OUT", "REOPENED_GOALS", "REOPENED_SELF", "REOPENED_REVIEW", "RESULT_TAKEN_BACK"] as const;
export type HrPerfHrAction = (typeof hrPerfHrActions)[number];
export const HR_PERF_HR_ACTION_LABELS: Record<HrPerfHrAction, string> = {
  LEFT_OUT: "Left out of the cycle",
  GOALS_LEFT_OUT: "Goals left out of the score",
  REOPENED_GOALS: "Goal sheet reopened",
  REOPENED_SELF: "Self review reopened",
  REOPENED_REVIEW: "Manager review returned",
  RESULT_TAKEN_BACK: "Result taken back"
};

/** A part the caller may not see now is null; the plan's table says which. */
export interface HrPerfEntryView {
  id: string;
  /** Always 0 for SELF: a number that rises would tell the person that something happened to an unpublished result. */
  version: number;
  /** How the caller sees it. A person with hr:config is SELF on their own. */
  as: "SELF" | "REVIEWER" | "HR";
  person: HrOrgPerson;
  designation: string | null;
  reviewer: HrOrgPerson | null;
  cycle: { id: string; name: string; periodStart: string; periodEnd: string; status: HrPerfCycleStatus; phases: HrPerfPhases; publishOn: string; goalsWeight: number; competenciesWeight: number };
  scale: HrPerfScale;
  competencies: Array<{ id: string; name: string; description: string }>;
  state: HrPerfEntryState;
  goalsLeftOut: boolean;
  sheet: HrPerfSheetView | null;
  self: HrPerfSelfView | null;
  review: HrPerfReviewView | null;
  peers: HrPerfPeerSummary | null;
  workFacts: HrPerfWorkFacts | null;
  result: HrPerfResult | null;
  /** Every change of the final rating, newest first. Reviewer and hr:config only. */
  ratingChanges: HrPerfRatingChange[];
  /** What HR did here and why, newest first. Reviewer and hr:config only; null for everybody else. */
  hrNotes: Array<{ what: HrPerfHrAction; reason: string; at: string; by: HrOrgPerson | null }> | null;
  goalCategories: string[];
  can: {
    editGoals: boolean;
    submitGoals: boolean;
    withdrawGoals: boolean;
    decideGoals: boolean;
    changeGoals: boolean;
    checkIn: boolean;
    editSelf: boolean;
    editReview: boolean;
    askPeers: boolean;
    acknowledge: boolean;
    reopen: HrPerfReopenPart[];
    leaveGoalsOut: boolean;
    leaveOut: boolean;
    withdrawResult: boolean;
    startPlan: boolean;
    aiGoalWording: boolean;
    aiComment: boolean;
    aiGaps: boolean;
  };
}

/* ---------- Peer feedback (Enterprise) ---------- */

export const HR_PERF_MAX_PEERS = 10;
/** The whole list. Named: somebody who has not answered may be taken off. Anonymous: people can only be added. */
export const hrPerfPeersSchema = z.strictObject({ version, peerIds: z.array(id).max(HR_PERF_MAX_PEERS, `Ask ${HR_PERF_MAX_PEERS} people or fewer.`).refine((all) => uniqueBy(all, (p) => p), "Each person can be asked once.") });
export const hrPerfPeerContentSchema = z.strictObject({ strengths: optional(3000), improvements: optional(3000) });
export type HrPerfPeerContent = z.infer<typeof hrPerfPeerContentSchema>;
export const hrPerfPeerSaveSchema = z.strictObject({ version, content: hrPerfPeerContentSchema });
export function hrPerfPeerProblems(content: HrPerfPeerContent): HrPerfProblem[] {
  return [
    ...(content.strengths.trim() === "" ? [{ path: "strengths", message: "Write what this person does well." }] : []),
    ...(content.improvements.trim() === "" ? [{ path: "improvements", message: "Write what they could do better." }] : [])
  ];
}

export interface HrPerfPeerSummary {
  anonymous: boolean;
  /** Reviewer and hr:config only; null for the person. In an anonymous cycle `answered` and `declined` are null: who did what is never shown. */
  asked: Array<{ person: HrOrgPerson; answered: boolean | null; declined: boolean | null }> | null;
  /** null in an anonymous cycle until the due date has passed. */
  received: number | null;
  /** HIDDEN_UNTIL_DUE and TOO_FEW are for anonymous cycles only. */
  shown: "YES" | "HIDDEN_UNTIL_DUE" | "TOO_FEW";
  minimum: number | null;
  /** Empty unless `shown` is YES. Anonymous: `by` is null, no dates, and an order that says nothing. */
  answers: Array<HrPerfPeerContent & { by: HrOrgPerson | null }>;
}

/** What somebody who was asked sees: the name and their own words, nothing else about the person. */
export interface HrPerfPeerRequestView {
  id: string;
  version: number;
  person: HrOrgPerson;
  cycle: string;
  dueOn: string;
  /** CLOSED: too late, or the review is already done. */
  status: "OPEN" | "SUBMITTED" | "DECLINED" | "CLOSED";
  rules: HrPerfPeerRules;
  content: HrPerfPeerContent;
  can: { edit: boolean; decline: boolean };
}

/* ---------- Calibration, results, numbers ---------- */

export interface HrPerfRatingChange {
  at: string;
  by: HrOrgPerson | null;
  from: number;
  to: number;
  reason: string;
}
/** `from` is the rating on screen: 409 HR_PERF_CHANGED when it is another one now. */
export const hrPerfFinalRatingSchema = z
  .strictObject({ from: rating, to: rating, reason: required("Say why the rating changes.", 500) })
  .refine((r) => r.from !== r.to, { path: ["to"], message: "Choose another rating." });
export type HrPerfFinalRatingInput = z.infer<typeof hrPerfFinalRatingSchema>;

/** Rules, not AI. Things to talk about, never a proposed rating. */
export const hrPerfDiscussFlags = ["SELF_DIFFERS", "SHORT_COMMENT", "NO_CHECK_INS"] as const;
export type HrPerfDiscussFlag = (typeof hrPerfDiscussFlags)[number];
export const HR_PERF_DISCUSS_LABELS: Record<HrPerfDiscussFlag, string> = {
  SELF_DIFFERS: "The self rating differs by more than 1",
  SHORT_COMMENT: "Little written reason for the highest or lowest rating",
  NO_CHECK_INS: "No check-ins on any goal"
};
/** SHORT_COMMENT: a goal rated at either end of the scale with a comment shorter than this. */
export const HR_PERF_SHORT_COMMENT = 40;

export interface HrPerfCalibrationRow {
  entryId: string;
  person: HrOrgPerson;
  designation: string | null;
  reviewer: HrOrgPerson | null;
  selfScore: number | null;
  score: number;
  /** What the score gives. */
  managerRating: number;
  finalRating: number;
  locked: boolean;
  flags: HrPerfDiscussFlag[];
}
export interface HrPerfCalibrationView {
  cycle: { id: string; name: string; version: number };
  scale: HrPerfScale;
  /** Submitted reviews. The caller's own is never here. */
  rows: HrPerfCalibrationRow[];
  /** People per final rating, lowest first, by reviewer. */
  grid: Array<{ reviewer: HrOrgPerson | null; counts: number[] }>;
  total: number[];
  /** Reviews not submitted yet, of people who still work here. The caller's own is not counted. */
  waiting: number;
  /** The caller is in this cycle: somebody else has to calibrate them. */
  callerIsIn: boolean;
  can: { change: boolean; finish: boolean; reopen: boolean };
}

/** No group below this size is shown on its own. */
export const HR_PERF_SMALL_GROUP = 5;
export interface HrPerfSpreadGroup {
  name: string;
  counts: number[];
}
export interface HrPerfSpread {
  /** Lowest rating first in every `counts`. */
  levels: string[];
  groups: HrPerfSpreadGroup[];
  /** The small groups together, when they are enough people. */
  others: number[] | null;
  /** People in no line above. */
  hidden: number;
  /** null when it would let somebody work out a hidden group. */
  total: number[] | null;
}
/** Pure: hides small groups, and the total too when the difference would give them away. */
export function hrPerfSpread(levels: string[], all: readonly HrPerfSpreadGroup[], smallest: number = HR_PERF_SMALL_GROUP): HrPerfSpread {
  const add = (lines: readonly HrPerfSpreadGroup[]) => levels.map((_, i) => sum(lines.map((l) => l.counts[i] ?? 0)));
  const groups = all.filter((g) => sum(g.counts) >= smallest);
  const small = all.filter((g) => sum(g.counts) > 0 && sum(g.counts) < smallest);
  const pool = add(small);
  const pooled = sum(pool) >= smallest;
  const safe = sum(pool) === 0 || pooled;
  const total = add(all);
  return { levels, groups, others: pooled ? pool : null, hidden: safe ? 0 : sum(pool), total: safe && sum(total) >= smallest ? total : null };
}

export const hrPerfExportKinds = ["progress", "ratings"] as const;
export type HrPerfExportKind = (typeof hrPerfExportKinds)[number];

/* ---------- Improvement plans (Enterprise) ---------- */

export const hrImprovementPlanStatuses = ["DRAFT", "ACTIVE", "CLOSED"] as const;
export type HrImprovementPlanStatus = (typeof hrImprovementPlanStatuses)[number];
export const HR_IMPROVEMENT_PLAN_STATUS_LABELS: Record<HrImprovementPlanStatus, string> = { DRAFT: "Draft", ACTIVE: "Running", CLOSED: "Finished" };
export const hrImprovementOutcomes = ["MET", "PARTLY_MET", "NOT_MET", "STOPPED"] as const;
export type HrImprovementOutcome = (typeof hrImprovementOutcomes)[number];
export const HR_IMPROVEMENT_OUTCOME_LABELS: Record<HrImprovementOutcome, string> = { MET: "Targets met", PARTLY_MET: "Targets partly met", NOT_MET: "Targets not met", STOPPED: "Stopped early" };

export const hrImprovementPlanInputSchema = z
  .strictObject({
    reason: required("Say why this plan is needed.", 2000),
    targets: z
      .array(z.strictObject({ id: itemId, text: required("Describe the target.", 500), dueOn: day }))
      .min(1, "Add at least one target.")
      .max(8, "Use 8 targets or fewer.")
      .refine((all) => uniqueBy(all, (t) => t.id)),
    support: required("Say what support the person gets.", 2000),
    reviewDates: z.array(day).min(1, "Add at least one review date.").max(12, "Use 12 review dates or fewer.").refine((all) => all.every((d, i) => i === 0 || d > (all[i - 1] ?? "")), "Put the review dates in order, each once."),
    startsOn: day,
    endsOn: day
  })
  .refine((p) => p.endsOn > p.startsOn, { path: ["endsOn"], message: "The end is before the start." })
  .refine((p) => p.reviewDates.every((d) => d >= p.startsOn && d <= p.endsOn), { path: ["reviewDates"], message: "Review dates must be inside the plan." })
  .refine((p) => p.targets.every((t) => t.dueOn >= p.startsOn && t.dueOn <= p.endsOn), { path: ["targets"], message: "Target dates must be inside the plan." });
export type HrImprovementPlanInput = z.infer<typeof hrImprovementPlanInputSchema>;
export const hrImprovementPlanCreateSchema = z.strictObject({
  personId: id,
  /** null = the person's manager, or the caller themselves without hr:config: only hr:config may name somebody else (422 on this field). */
  managerId: id.nullable(),
  plan: hrImprovementPlanInputSchema
});
export type HrImprovementPlanCreateInput = z.infer<typeof hrImprovementPlanCreateSchema>;
export const hrImprovementPlanSaveSchema = z.strictObject({ version, plan: hrImprovementPlanInputSchema });
/** A running plan: a later end, more review dates or a new manager. Reason, targets and support stay as the person read them. */
export const hrImprovementPlanExtendSchema = z.strictObject({ version, endsOn: day, reviewDates: z.array(day).min(1, "Add at least one review date.").max(12, "Use 12 review dates or fewer."), managerId: id, reason });
export const hrImprovementPlanNoteSchema = z.strictObject({ version, reviewDate: day, progress: z.enum(hrPerfCheckInStatuses, "Choose a status."), note: required("Write what was discussed.", 2000) });
export const hrImprovementPlanCloseSchema = z.strictObject({ version, outcome: z.enum(hrImprovementOutcomes, "Choose the outcome."), note: required("Say how it ended.", 2000) });

export interface HrImprovementPlanRow {
  id: string;
  person: HrOrgPerson;
  manager: HrOrgPerson | null;
  status: HrImprovementPlanStatus;
  startsOn: string;
  endsOn: string;
  /** The first review date without a note. null when all are done, or it is not running. */
  nextReviewOn: string | null;
  outcome: HrImprovementOutcome | null;
}
export interface HrImprovementPlanList {
  items: HrImprovementPlanRow[];
  total: number;
  page: number;
  canCreate: boolean;
}
export interface HrImprovementPlanView extends HrImprovementPlanRow {
  version: number;
  plan: HrImprovementPlanInput;
  notes: Array<{ reviewDate: string; at: string; by: HrOrgPerson | null; progress: HrPerfCheckInStatus; note: string }>;
  /** The person has read it. It does not mean they agree. */
  readAt: string | null;
  outcomeNote: string;
  can: { edit: boolean; start: boolean; remove: boolean; extend: boolean; note: boolean; close: boolean; markRead: boolean };
}

/* ---------- Menus, My reviews, team, approvals ---------- */

export interface HrPerfAccess {
  /** The module is on. When it is off the pages stay readable for whoever has something in them. */
  performance: boolean;
  advanced: boolean;
  /** My goals and My reviews: in a cycle that has opened, asked for feedback, or has a plan. */
  mine: boolean;
  /** Reviews at least one person, or runs a plan. */
  reviews: boolean;
  /** hr:view. */
  cycles: boolean;
  configure: boolean;
  /** Goal sheets and goal changes waiting for the caller's decision. */
  waiting: number;
}
export interface HrPerfMine {
  /** Newest cycle first. `result` once published. */
  entries: Array<{ id: string; cycle: { id: string; name: string; periodStart: string; periodEnd: string; status: HrPerfCycleStatus }; reviewer: HrOrgPerson | null; state: HrPerfEntryState; goals: HrPerfSheetStatus | null; self: "NONE" | "DRAFT" | "SUBMITTED" | null; next: { step: HrPerfStep; dueOn: string } | null; result: HrPerfResult | null }>;
  peerRequests: Array<{ id: string; person: HrOrgPerson; cycle: string; dueOn: string; status: HrPerfPeerRequestView["status"] }>;
  /** Running and finished plans about the caller, never a draft. */
  plans: HrImprovementPlanRow[];
}
/** For My approvals. */
export interface HrPerfInboxItem {
  entryId: string;
  kind: "GOALS" | "GOAL_CHANGE";
  /** GOAL_CHANGE only. */
  changeId: string | null;
  person: HrOrgPerson;
  cycle: string;
  since: string;
}

/* ---------- AI: wording help only. Never a rating, a promotion or pay. ---------- */

export const hrPerfGoalWordingRequestSchema = z.strictObject({ title: required("Write the goal first.", 200), measure: optional(300), category: optional(40) });
export type HrPerfGoalWordingRequest = z.infer<typeof hrPerfGoalWordingRequestSchema>;
/** What the person did not say stays a gap in square brackets, "[how many]": the server allows no number or date that was not in the request. */
export interface HrPerfGoalWording {
  title: string;
  measure: string;
}

export const hrPerfSourceKinds = ["GOAL", "CHECK_IN", "SELF_REVIEW", "WORK_FACTS"] as const;
export type HrPerfSourceKind = (typeof hrPerfSourceKinds)[number];
/** Every sentence has a source; the server drops one that has none. The manager edits and inserts it. */
export interface HrPerfCommentDraft {
  sentences: Array<{ text: string; sources: Array<{ kind: HrPerfSourceKind; goalId: string | null; label: string }> }>;
}

/** The model may only pick from these codes; the sentences are ours. */
export const hrPerfGaps = ["NO_RESULT", "NO_NUMBER", "NO_DATE", "NO_EXAMPLE"] as const;
export type HrPerfGap = (typeof hrPerfGaps)[number];
export const HR_PERF_GAP_LABELS: Record<HrPerfGap, string> = {
  NO_RESULT: "The comment does not say what happened",
  NO_NUMBER: "The goal has a number, the comment has none",
  NO_DATE: "The comment does not say when",
  NO_EXAMPLE: "There is no example"
};
export interface HrPerfGapList {
  goals: Array<{ goalId: string; gaps: HrPerfGap[] }>;
}
