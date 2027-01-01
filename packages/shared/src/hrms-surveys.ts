/**
 * WHAT: short surveys (part F item 5 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md), served under /api/hr/surveys.
 *
 * ANONYMOUS means it: an answer is stored without a person, a time, an order, or anything that joins the answers of one person
 * (HrSurveyAnswer in schema.prisma), and sealed with the HR key until the survey has closed. Who has answered is stored apart, as yes or no, for reminders only, and no page shows it.
 * HR reads the results after the survey has closed, never before: two looks at a running survey would show what the person in between
 * said. No group under HR_SURVEY_SMALL_GROUP answers is shown, and small groups are put together until nobody can be worked out from
 * the difference (hrSurveyGroups).
 */
import { z } from "zod";
import { hrAudienceSchema, hrMoment, hrOptionalPlainText, hrPlainText, hrSeenVersion, hrWholeNumber, type HrAudienceView } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import { hrMediaListSchema, type HrRichText, type HrRichTextEdit } from "./hrms-media.js";

export const HR_SURVEY_MAX_QUESTIONS = 10;
export const HR_SURVEY_MAX_OPTIONS = 10;
export const HR_SURVEY_SMALL_GROUP = 5;
export const HR_SURVEY_RATINGS = [1, 2, 3, 4, 5] as const;
export const HR_SURVEY_TEXT_MAX = 2000;

export const hrSurveyQuestionKinds = ["RATING", "CHOICE", "TEXT"] as const;
export type HrSurveyQuestionKind = (typeof hrSurveyQuestionKinds)[number];
export const HR_SURVEY_QUESTION_KIND_LABELS: Record<HrSurveyQuestionKind, string> = { RATING: "Rating from 1 to 5", CHOICE: "Choose one", TEXT: "Own words" };

const itemId = z.string().regex(/^[\w-]{1,40}$/, "Reload the page and try again.");
const unique = <T>(list: readonly T[], of: (item: T) => string) => new Set(list.map(of)).size === list.length;
const optionSchema = hrStrictObject({ id: itemId, text: hrPlainText("Write the choice.", 120) });
export const hrSurveyQuestionSchema = hrStrictObject({
  id: itemId,
  kind: z.enum(hrSurveyQuestionKinds),
  text: hrPlainText("Write the question.", 300),
  required: z.boolean(),
  options: z.array(optionSchema).max(HR_SURVEY_MAX_OPTIONS, `Use ${HR_SURVEY_MAX_OPTIONS} choices or fewer.`)
})
  .refine((q) => (q.kind === "CHOICE" ? q.options.length >= 2 : q.options.length === 0), { path: ["options"], message: "Give at least two choices." })
  .refine((q) => unique(q.options, (o) => o.id) && unique(q.options, (o) => o.text.toLocaleLowerCase("en")), { path: ["options"], message: "Every choice must be different." });
export type HrSurveyQuestion = z.infer<typeof hrSurveyQuestionSchema>;

export const hrSurveyBreakdowns = ["NONE", "DEPARTMENT", "SITE"] as const;
export type HrSurveyBreakdown = (typeof hrSurveyBreakdowns)[number];
export const HR_SURVEY_BREAKDOWN_LABELS: Record<HrSurveyBreakdown, string> = { NONE: "Do not split", DEPARTMENT: "By department", SITE: "By site" };

export const hrSurveyInputSchema = hrStrictObject({
  title: hrPlainText("Write a title.", 150),
  intro: hrOptionalPlainText(2000),
  /** Beside the introduction. Left out: it stays as it is. */
  media: hrMediaListSchema.optional(),
  questions: z
    .array(hrSurveyQuestionSchema)
    .min(1, "Add at least one question.")
    .max(HR_SURVEY_MAX_QUESTIONS, `Use ${HR_SURVEY_MAX_QUESTIONS} questions or fewer.`)
    .refine((all) => unique(all, (q) => q.id), "Reload the page and try again."),
  anonymous: z.boolean(),
  breakdown: z.enum(hrSurveyBreakdowns),
  audience: hrAudienceSchema,
  /** null: at once when it is published. */
  opensAt: hrMoment.nullable(),
  closesAt: hrMoment
}).refine((s) => s.opensAt === null || s.closesAt > s.opensAt, { path: ["closesAt"], message: "It must close after it opens." });
export type HrSurveyInput = z.infer<typeof hrSurveyInputSchema>;
export const hrSurveySaveSchema = hrStrictObject({ version: hrSeenVersion, survey: hrSurveyInputSchema });
/** An open survey may only stay open longer. */
export const hrSurveyExtendSchema = hrStrictObject({ version: hrSeenVersion, closesAt: hrMoment });

export const hrSurveyStates = ["DRAFT", "SCHEDULED", "OPEN", "CLOSED"] as const;
export type HrSurveyState = (typeof hrSurveyStates)[number];
export const HR_SURVEY_STATE_LABELS: Record<HrSurveyState, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", OPEN: "Open", CLOSED: "Closed" };
export function hrSurveyStateOf(s: { status: string; opensAt: Date | null; closesAt: Date | null }, now: Date): HrSurveyState {
  if (s.status !== "PUBLISHED" || s.opensAt === null || s.closesAt === null) return "DRAFT";
  if (s.closesAt <= now) return "CLOSED";
  return s.opensAt > now ? "SCHEDULED" : "OPEN";
}

/* ---------- Answering ---------- */

/** What stands above the first question, word for word. */
export const HR_SURVEY_ANONYMOUS_PROMISE =
  "This survey is anonymous. Your answers are stored without your name, the time or anything else that leads to you. HR reads the results only after the survey has closed, and never for fewer than 5 people. The app only remembers that you have answered, so it stops reminding you.";
export const HR_SURVEY_NAMED_WARNING = "This survey is not anonymous. HR sees your name next to your answers.";
export const HR_SURVEY_TEXT_HINT_ANONYMOUS = "HR reads these words as you write them. Leave out names and details that only you would know.";

export const hrSurveyAnswersSchema = hrStrictObject({
  /** The promise the person read. Refused when it is not what the survey is. */
  anonymous: z.boolean(),
  answers: z.array(hrStrictObject({ questionId: itemId, value: z.string().max(40).nullable(), text: hrOptionalPlainText(HR_SURVEY_TEXT_MAX) })).max(HR_SURVEY_MAX_QUESTIONS)
});
export type HrSurveyAnswers = z.infer<typeof hrSurveyAnswersSchema>;
export type HrSurveyAnswerItem = HrSurveyAnswers["answers"][number];

export interface HrSurveyProblem {
  questionId: string;
  message: string;
}
const REQUIRED: Record<HrSurveyQuestionKind, string> = { RATING: "Choose a number.", CHOICE: "Choose one answer.", TEXT: "Write an answer." };
const allowedValues = (q: HrSurveyQuestion): string[] => (q.kind === "RATING" ? HR_SURVEY_RATINGS.map(String) : q.options.map((o) => o.id));
function answerProblem(q: HrSurveyQuestion, given: HrSurveyAnswerItem | undefined): string | null {
  const said = q.kind === "TEXT" ? (given?.text ?? "") : (given?.value ?? "");
  if (said === "") return q.required ? REQUIRED[q.kind] : null;
  return q.kind === "TEXT" || allowedValues(q).includes(said) ? null : REQUIRED[q.kind];
}
/** Pure: what is missing or not one of the choices. The page and the server ask the same function. */
export function hrSurveyProblems(questions: readonly HrSurveyQuestion[], answers: readonly HrSurveyAnswerItem[]): HrSurveyProblem[] {
  const byId = new Map(answers.map((a) => [a.questionId, a]));
  return questions.flatMap((q) => {
    const message = answerProblem(q, byId.get(q.id));
    return message === null ? [] : [{ questionId: q.id, message }];
  });
}

/** Media, hashtags and people are those of the introduction. */
export interface HrMySurvey extends HrRichText {
  id: string;
  title: string;
  intro: string;
  anonymous: boolean;
  closesAt: string;
  questions: HrSurveyQuestion[];
  answered: boolean;
}
export interface HrMySurveys {
  /** Open ones only: a closed survey can't be answered any more. With a hashtag asked for: only those, but `waiting` is over all. */
  items: HrMySurvey[];
  waiting: number;
}

/* ---------- HR ---------- */

export interface HrSurveyCounts {
  people: number;
  /** null: an anonymous survey with fewer than five answers so far. A number that small would show who the next one was. */
  answered: number | null;
  /** An anonymous survey that is not settled: `answered` goes up in steps of five, so nobody can watch one person answer. */
  atLeast?: true;
}
export function hrSurveyAnsweredText({ answered, people, atLeast }: HrSurveyCounts): string {
  if (answered === null) return `Fewer than ${HR_SURVEY_SMALL_GROUP} of ${people}`;
  return atLeast ? `At least ${answered} of ${people}` : `${answered} of ${people}`;
}
export interface HrSurveyRow {
  id: string;
  version: number;
  title: string;
  state: HrSurveyState;
  anonymous: boolean;
  audience: HrAudienceView;
  opensAt: string | null;
  closesAt: string | null;
  questions: number;
  /** null while nobody can answer yet. */
  counts: HrSurveyCounts | null;
  tags: string[];
}
export interface HrSurveyView extends Omit<HrSurveyRow, "questions">, HrRichTextEdit {
  intro: string;
  questions: HrSurveyQuestion[];
  breakdown: HrSurveyBreakdown;
  can: { edit: boolean; publish: boolean; close: boolean; extend: boolean; remove: boolean; remind: boolean };
}
export interface HrSurveyList {
  items: HrSurveyRow[];
  can: { write: boolean };
}

/* ---------- Results ---------- */

export interface HrSurveyGroupCounts {
  name: string;
  /** In the order of the ratings or choices. */
  counts: number[];
}
export interface HrSurveyGroups {
  groups: HrSurveyGroupCounts[];
  /** The small groups together, always enough people. */
  others: number[] | null;
}
const sumOf = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
/**
 * Pure. No group under `smallest` stands alone. While the small ones together are still too few, the smallest shown groups join them:
 * the total stands on the same page, so a group that is only left out could be worked out from the difference.
 * `names`: the groups that end up in "others", for whoever forgets them for good.
 */
export function hrSurveyGroups(all: readonly HrSurveyGroupCounts[], smallest: number = HR_SURVEY_SMALL_GROUP): HrSurveyGroups & { names: string[] } {
  const present = all.filter((g) => sumOf(g.counts) > 0);
  let shown = present.filter((g) => sumOf(g.counts) >= smallest);
  let pool = present.filter((g) => sumOf(g.counts) < smallest);
  const size = () => sumOf(pool.map((g) => sumOf(g.counts)));
  while (pool.length > 0 && size() < smallest && shown.length > 0) {
    const least = Math.min(...shown.map((g) => sumOf(g.counts)));
    // Groups of the same size join together, so the order of the list decides nothing.
    pool = [...pool, ...shown.filter((g) => sumOf(g.counts) === least)];
    shown = shown.filter((g) => sumOf(g.counts) !== least);
  }
  const width = Math.max(0, ...present.map((g) => g.counts.length));
  const others = size() >= smallest ? Array.from({ length: width }, (_, i) => sumOf(pool.map((g) => g.counts[i] ?? 0))) : null;
  return { groups: shown, others, names: pool.map((g) => g.name) };
}
/** The mean of a rating question, one decimal. */
export function hrSurveyMean(counts: readonly number[]): number | null {
  const people = sumOf(counts);
  return people === 0 ? null : Math.round((sumOf(counts.map((n, i) => n * (i + 1))) / people) * 10) / 10;
}

export interface HrSurveyNamedText {
  person: string;
  text: string;
}
export interface HrSurveyQuestionResult {
  id: string;
  kind: HrSurveyQuestionKind;
  text: string;
  /** null: fewer than five answered it, so nothing about it is shown. */
  answers: number | null;
  /** The ratings or choices. Empty for text. */
  options: string[];
  counts: number[] | null;
  mean: number | null;
  split: HrSurveyGroups | null;
  /** In no order: shuffled each time. */
  texts: string[] | null;
  /** Only for a survey that is not anonymous. */
  named: HrSurveyNamedText[] | null;
}
export type HrSurveyResultState = "NOT_CLOSED" | "TOO_FEW" | "SHOWN";
export interface HrSurveyResults {
  state: HrSurveyResultState;
  anonymous: boolean;
  breakdown: HrSurveyBreakdown;
  counts: HrSurveyCounts;
  questions: HrSurveyQuestionResult[];
  /** Text questions with enough answers for AI to group. */
  aiQuestions: string[];
}

/* ---------- AI themes ---------- */

export interface HrSurveyThemes {
  themes: { title: string; detail: string }[];
}
export const hrSurveyThemesSchema = hrStrictObject({ questionId: itemId });
export const HR_SURVEY_THEMES_NOTE = "AI grouped these from at least five answers. It can be wrong: read the answers before you act. Nothing is kept.";

/* ---------- Settings ---------- */

export const hrSurveySettingsSchema = hrStrictObject({
  version: hrSeenVersion,
  anonymousByDefault: z.boolean(),
  /** Days between two reminders to those who have not answered. */
  remindEveryDays: hrWholeNumber(1, 30),
  /** 0: no reminders. */
  remindTimes: hrWholeNumber(0, 5)
});
export type HrSurveySettings = z.infer<typeof hrSurveySettingsSchema>;
export const HR_DEFAULT_SURVEY_SETTINGS: HrSurveySettings = { version: 0, anonymousByDefault: true, remindEveryDays: 3, remindTimes: 2 };
