/**
 * WHAT: courses with content, served under /api/hr/learning (docs/superpowers/plans/2026-12-28-learning-courses.md). A learning course is a
 * course of the training register (hrms-training.ts) and has its id: giving it, due dates, renewal and goals stay there.
 * A question that is on its way to somebody who answers it (HrLearningAskedQuestion) has no field for what is right, so none can be sent.
 */
import { z } from "zod";
import { hrOptionalPlainText, hrPlainText, hrSeenVersion, hrWholeNumber } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import { hrMediaListSchema, hrTagQuery, type HrRichText, type HrRichTextEdit } from "./hrms-media.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrTrainingState } from "./hrms-training.js";

const id = z.string().min(1).max(191);
const MB = 1024 * 1024;

/* ---------- Files ---------- */

export const hrLearningFileKinds = ["VIDEO", "DOCUMENT", "PACKAGE"] as const;
export type HrLearningFileKind = (typeof hrLearningFileKinds)[number];
/** The existing upload limits. A longer video is a link lesson until large uploads are there. */
export const HR_LEARNING_FILE_MAX_BYTES: Record<HrLearningFileKind, number> = { VIDEO: 25 * MB, DOCUMENT: 10 * MB, PACKAGE: 25 * MB };
export const hrLearningFileFormSchema = hrStrictObject({ kind: z.enum(hrLearningFileKinds, "Choose what kind of file it is.") });
export interface HrLearningFileView {
  id: string;
  kind: HrLearningFileKind;
  name: string;
  mime: string;
  sizeBytes: number;
}

/* ---------- Lessons ---------- */

export const hrLearningLessonKinds = ["VIDEO", "DOCUMENT", "TEXT", "LINK", "QUIZ", "SCORM"] as const;
export type HrLearningLessonKind = (typeof hrLearningLessonKinds)[number];
export const HR_LEARNING_LESSON_LABELS: Record<HrLearningLessonKind, string> = { VIDEO: "Video", DOCUMENT: "Document", TEXT: "Text", LINK: "Link", QUIZ: "Quiz", SCORM: "Package" };
export const HR_LEARNING_TEXT_MAX = 50_000;
export const HR_LEARNING_QUIZ_MAX_QUESTIONS = 100;

export const hrLearningQuizSchema = hrStrictObject({
  passPercent: hrWholeNumber(1, 100),
  /** null: as many as they like. */
  attempts: hrWholeNumber(1, 20).nullable(),
  /** null: no limit. */
  timeLimitMinutes: hrWholeNumber(1, 240).nullable(),
  /** Questions and answers in a new order for every attempt. */
  shuffle: z.boolean(),
  /** How many of the questions one attempt gets, chosen by chance. null: all. */
  draw: hrWholeNumber(1, HR_LEARNING_QUIZ_MAX_QUESTIONS).nullable(),
  questionIds: z.array(id).max(HR_LEARNING_QUIZ_MAX_QUESTIONS, `Choose ${HR_LEARNING_QUIZ_MAX_QUESTIONS} questions or fewer.`)
})
  .refine((q) => new Set(q.questionIds).size === q.questionIds.length, { path: ["questionIds"], message: "Choose each question once." })
  .refine((q) => q.draw === null || q.draw <= q.questionIds.length, { path: ["draw"], message: "There are fewer questions than an attempt should get." });
export type HrLearningQuiz = z.infer<typeof hrLearningQuizSchema>;

const lessonBase = {
  title: hrPlainText("Name the lesson.", 150),
  /** About how long it takes. */
  minutes: hrWholeNumber(1, 600).nullable(),
  required: z.boolean(),
  /** Above whatever the lesson is. Left out: it stays as it is. */
  media: hrMediaListSchema.optional()
};
/** Can be opened from the catalogue without the course. */
const preview = z.boolean();
const secureLink = z.string("Paste a web address.").trim().max(1000, "Use 1000 characters or fewer.").regex(/^https:\/\/[^\s/]\S*$/i, "Paste a full web address that starts with https://.");
export const hrLearningLessonSchema = z.discriminatedUnion("kind", [
  hrStrictObject({ kind: z.literal("VIDEO"), ...lessonBase, preview, fileId: id }),
  hrStrictObject({ kind: z.literal("DOCUMENT"), ...lessonBase, preview, fileId: id }),
  hrStrictObject({ kind: z.literal("TEXT"), ...lessonBase, preview, body: hrPlainText("Write the text of the lesson.", HR_LEARNING_TEXT_MAX) }),
  hrStrictObject({ kind: z.literal("LINK"), ...lessonBase, preview, link: secureLink }),
  hrStrictObject({ kind: z.literal("QUIZ"), ...lessonBase, quiz: hrLearningQuizSchema }),
  hrStrictObject({ kind: z.literal("SCORM"), ...lessonBase, fileId: id })
]);
export type HrLearningLessonInput = z.infer<typeof hrLearningLessonSchema>;

/* ---------- Writing a course ---------- */

export const hrLearningCourseStatuses = ["DRAFT", "PUBLISHED"] as const;
export type HrLearningCourseStatus = (typeof hrLearningCourseStatuses)[number];
export const HR_LEARNING_SECTIONS_MAX = 50;
export const HR_LEARNING_LESSONS_MAX = 300;

/** Every change of a course carries the version the editor saw. 0: the course has no content yet. */
export const hrLearningCourseSaveSchema = hrStrictObject({
  version: hrSeenVersion,
  category: hrOptionalPlainText(80),
  /** People find it in the catalogue and can start it themselves. */
  catalogue: z.boolean(),
  /** One lesson after the other. */
  ordered: z.boolean(),
  certificate: z.boolean()
});
export const hrLearningPublishSchema = hrStrictObject({ version: hrSeenVersion, published: z.boolean() });
export const hrLearningSectionSchema = hrStrictObject({ version: hrSeenVersion, title: hrPlainText("Name the section.", 150) });
export const hrLearningLessonSaveSchema = hrStrictObject({ version: hrSeenVersion, lesson: hrLearningLessonSchema });
/** The whole arrangement: every section and every lesson once. */
export const hrLearningOrderSchema = hrStrictObject({
  version: hrSeenVersion,
  sections: z.array(hrStrictObject({ id, lessons: z.array(id).max(HR_LEARNING_LESSONS_MAX) })).max(HR_LEARNING_SECTIONS_MAX)
});

/** Hashtags and people are those of a text lesson. */
export interface HrLearningLessonEdit extends HrRichTextEdit {
  id: string;
  kind: HrLearningLessonKind;
  title: string;
  minutes: number | null;
  required: boolean;
  preview: boolean;
  body: string | null;
  link: string | null;
  file: HrLearningFileView | null;
  quiz: HrLearningQuiz | null;
}
export interface HrLearningCourseEdit {
  id: string;
  version: number;
  title: string;
  status: HrLearningCourseStatus;
  category: string;
  catalogue: boolean;
  ordered: boolean;
  certificate: boolean;
  sections: { id: string; title: string; lessons: HrLearningLessonEdit[] }[];
  /** What stands in the way of publishing. */
  missing: string[];
  /** Why a package can't be imported on this server. null: it can. */
  packagesOff: string | null;
}
export interface HrLearningCourseList {
  items: { id: string; title: string; status: HrLearningCourseStatus | "NONE"; category: string; catalogue: boolean; lessons: number; archived: boolean }[];
}

/* ---------- The question bank ---------- */

export const hrLearningQuestionKinds = ["SINGLE", "MULTIPLE", "TRUE_FALSE"] as const;
export type HrLearningQuestionKind = (typeof hrLearningQuestionKinds)[number];
export const HR_LEARNING_QUESTION_LABELS: Record<HrLearningQuestionKind, string> = { SINGLE: "One answer", MULTIPLE: "Several answers", TRUE_FALSE: "True or false" };
const RIGHT_COUNT = "Mark the right answer: exactly one, or for several answers at least one.";
export const hrLearningQuestionSchema = hrStrictObject({
  topic: hrPlainText("Give it a topic.", 80),
  kind: z.enum(hrLearningQuestionKinds, "Choose the kind of question."),
  text: hrPlainText("Write the question.", 1000),
  options: z.array(hrStrictObject({ text: hrPlainText("Write the answer.", 500), correct: z.boolean() })).min(2, "Write at least two answers.").max(10, "Write ten answers or fewer."),
  /** Shown with the right answers, after an attempt that was passed. */
  explanation: hrOptionalPlainText(1000)
})
  .refine((q) => new Set(q.options.map((o) => o.text.toLocaleLowerCase("en"))).size === q.options.length, { path: ["options"], message: "Two answers are the same." })
  .refine((q) => q.kind !== "TRUE_FALSE" || q.options.length === 2, { path: ["options"], message: "True or false has two answers." })
  .refine((q) => {
    const right = q.options.filter((o) => o.correct).length;
    return q.kind === "MULTIPLE" ? right >= 1 : right === 1;
  }, { path: ["options"], message: RIGHT_COUNT });
export type HrLearningQuestionInput = z.infer<typeof hrLearningQuestionSchema>;
export const hrLearningQuestionSaveSchema = hrStrictObject({ version: hrSeenVersion, question: hrLearningQuestionSchema });
export const hrLearningArchiveSchema = hrStrictObject({ version: hrSeenVersion, archived: z.boolean() });
export interface HrLearningQuestionView extends HrLearningQuestionInput {
  id: string;
  version: number;
  archived: boolean;
  /** How many quizzes ask it. */
  quizzes: number;
}
export const HR_LEARNING_PAGE_SIZE = 50;
const page = z.string().regex(/^[1-9]\d{0,3}$/).optional();
export const hrLearningQuestionsQuerySchema = hrStrictObject({ topic: z.string().trim().max(80).optional(), q: z.string().trim().max(100).optional(), archived: z.enum(["true", "false"]).optional(), page });
export interface HrLearningQuestions {
  items: HrLearningQuestionView[];
  topics: string[];
  total: number;
  page: number;
  pageSize: number;
}

/* ---------- Learning ---------- */

export type HrLearningLessonState = "LOCKED" | "OPEN" | "STARTED" | "DONE";
export interface HrLearningLessonRow {
  id: string;
  kind: HrLearningLessonKind;
  title: string;
  minutes: number | null;
  required: boolean;
  preview: boolean;
  state: HrLearningLessonState;
}
/** Of the required lessons. */
export interface HrLearningShare {
  done: number;
  of: number;
}
export interface HrLearningCoursePage {
  id: string;
  title: string;
  summary: string;
  category: string;
  /** Their training record, or null when they look at it in the catalogue. */
  record: { id: string; state: HrTrainingState; optional: boolean; dueOn: string | null; completedOn: string | null; expiresOn: string | null } | null;
  sections: { id: string; title: string; lessons: HrLearningLessonRow[] }[];
  share: HrLearningShare;
  /** The lesson to go on with. */
  next: string | null;
  /** Everything is done, and somebody else in HR has to confirm it. */
  waitsForHr: boolean;
  certificateId: string | null;
  can: { start: boolean };
}
export interface HrLearningCard {
  courseId: string;
  title: string;
  summary: string;
  category: string;
  lessons: number;
  minutes: number;
}
export interface HrMyLearningCourse extends HrLearningCard {
  state: HrTrainingState;
  optional: boolean;
  dueOn: string | null;
  completedOn: string | null;
  expiresOn: string | null;
  share: HrLearningShare;
}
export interface HrMyLearningPath {
  id: string;
  title: string;
  summary: string;
  done: boolean;
  courses: { courseId: string; title: string; state: "DONE" | "NOW" | "LATER" }[];
}
export interface HrMyLearningSuggestion {
  id: string;
  course: HrLearningCard;
  from: HrOrgPerson;
  note: string;
}
export interface HrLearningCertificateRow {
  id: string;
  number: string;
  courseTitle: string;
  issuedOn: string;
  expiresOn: string | null;
}
export interface HrMyLearning {
  courses: HrMyLearningCourse[];
  paths: HrMyLearningPath[];
  suggestions: HrMyLearningSuggestion[];
  certificates: HrLearningCertificateRow[];
}
export const hrLearningCatalogueQuerySchema = hrStrictObject({ q: z.string().trim().max(100).optional(), category: z.string().trim().max(80).optional(), tag: hrTagQuery, page });
export interface HrLearningCatalogue {
  items: (HrLearningCard & { mine: "NONE" | "OPEN" | "DONE" })[];
  categories: string[];
  total: number;
  page: number;
  pageSize: number;
}

export const hrLearningPositionSchema = hrStrictObject({ seconds: hrWholeNumber(0, 86_400) });
export interface HrLearningQuizState {
  questions: number;
  passPercent: number;
  attempts: number | null;
  /** null: no limit. */
  attemptsLeft: number | null;
  timeLimitMinutes: number | null;
  /** The one that is still open, to go on with. */
  openAttemptId: string | null;
  results: { id: string; number: number; finishedAt: string; scorePercent: number; passed: boolean }[];
}
/** One lesson as somebody reads it. */
export interface HrLearningLessonPage extends HrRichText {
  id: string;
  courseId: string;
  kind: HrLearningLessonKind;
  title: string;
  state: HrLearningLessonState;
  body: string | null;
  link: string | null;
  /** `url` is for this person and some hours. It stops earlier when they may not see the lesson any more. */
  file: { url: string; name: string; mime: string; sizeBytes: number } | null;
  positionSeconds: number;
  quiz: HrLearningQuizState | null;
}
export interface HrLearningLaunch {
  /** On the separate address, for a frame. */
  url: string;
}

/* ---------- An attempt ---------- */

export interface HrLearningAskedQuestion {
  id: string;
  kind: HrLearningQuestionKind;
  text: string;
  options: { id: string; text: string }[];
}
export const hrLearningAnswersSchema = hrStrictObject({
  answers: z.array(hrStrictObject({ questionId: id, optionIds: z.array(id).max(10) })).max(HR_LEARNING_QUIZ_MAX_QUESTIONS)
}).refine((a) => new Set(a.answers.map((x) => x.questionId)).size === a.answers.length, { path: ["answers"], message: "Answer each question once." });
export type HrLearningAnswers = z.infer<typeof hrLearningAnswersSchema>["answers"];
export interface HrLearningOpenAttempt {
  id: string;
  number: number;
  startedAt: string;
  endsAt: string | null;
  questions: HrLearningAskedQuestion[];
  answers: HrLearningAnswers;
}
export interface HrLearningAttemptResult {
  id: string;
  number: number;
  scorePercent: number;
  passPercent: number;
  passed: boolean;
  /** The time ran out: what was saved in time counted. */
  late: boolean;
  courseDone: boolean;
  attemptsLeft: number | null;
  /**
   * What was right and wrong. `correct` and `explanation` come only with an attempt that was passed, and never while the person has an open
   * attempt at the lesson. After the last attempt that failed: which questions were wrong, with both of them null. Otherwise null.
   */
  review: (HrLearningAskedQuestion & { chosen: string[]; right: boolean; correct: string[] | null; explanation: string | null })[] | null;
}
/** Pure: right when exactly the right answers are chosen. */
export function hrLearningIsRight(chosen: readonly string[], correct: readonly string[]): boolean {
  const picked = new Set(chosen);
  return picked.size === new Set(correct).size && correct.every((c) => picked.has(c));
}
/** Pure: rounded down, so 79.9 is not a pass at 80. */
export const hrLearningPercent = (right: number, of: number): number => (of === 0 ? 0 : Math.floor((right * 100) / of));

/* ---------- Paths ---------- */

export const hrLearningPathSchema = hrStrictObject({
  title: hrPlainText("Name the path.", 150),
  summary: hrOptionalPlainText(2000),
  courses: z
    .array(hrStrictObject({ courseId: id, dueDays: hrWholeNumber(1, 365).nullable() }))
    .min(1, "Choose at least one course.")
    .max(30, "Choose 30 courses or fewer.")
    .refine((all) => new Set(all.map((c) => c.courseId)).size === all.length, "Choose each course once.")
});
export type HrLearningPathInput = z.infer<typeof hrLearningPathSchema>;
export const hrLearningPathSaveSchema = hrStrictObject({ version: hrSeenVersion, path: hrLearningPathSchema });
export const hrLearningRuleKinds = ["DEPARTMENT", "DESIGNATION", "NEW_JOINER"] as const;
export type HrLearningRuleKind = (typeof hrLearningRuleKinds)[number];
export const HR_LEARNING_RULE_LABELS: Record<HrLearningRuleKind, string> = { DEPARTMENT: "Department", DESIGNATION: "Job title", NEW_JOINER: "Everybody who joins from now on" };
export const hrLearningPathAssignSchema = z.discriminatedUnion("kind", [
  hrStrictObject({ kind: z.literal("PERSON"), ids: z.array(id).min(1, "Choose at least one person.").max(200, "Choose 200 people or fewer.") }),
  hrStrictObject({ kind: z.enum(["DEPARTMENT", "DESIGNATION"]), targetId: id }),
  hrStrictObject({ kind: z.literal("NEW_JOINER") })
]);
export interface HrLearningPathRow {
  id: string;
  version: number;
  title: string;
  summary: string;
  archived: boolean;
  courses: { courseId: string; title: string; dueDays: number | null; published: boolean }[];
  counts: { active: number; done: number };
}
export interface HrLearningPathView extends HrLearningPathRow {
  rules: { id: string; kind: HrLearningRuleKind; name: string | null; since: string }[];
  people: { enrolmentId: string; person: HrOrgPerson; done: number; of: number; finishedOn: string | null }[];
}

/* ---------- Managers ---------- */

export const hrLearningSuggestSchema = hrStrictObject({ courseId: id, userId: id, note: hrOptionalPlainText(300) });
export const hrLearningAnswerSuggestionSchema = hrStrictObject({ accept: z.boolean() });
/** Courses and how far they are. No score, no attempt and no answer: those are the person's and HR's. */
export interface HrTeamLearning {
  items: { person: HrOrgPerson; courseId: string; title: string; state: HrTrainingState; optional: boolean; dueOn: string | null; share: HrLearningShare }[];
  people: HrOrgPerson[];
  suggestions: { id: string; person: HrOrgPerson; title: string; state: "OPEN" | "ACCEPTED" | "DECLINED" }[];
  can: { suggest: boolean };
}

/* ---------- Results for HR ---------- */

export const hrLearningReportQuerySchema = hrStrictObject({ departmentId: id.optional() });
export interface HrLearningReportRow {
  id: string;
  title: string;
  given: number;
  started: number;
  done: number;
  overdue: number;
  /** Of the people who finished a quiz of it, percent. null: nobody did. */
  passed: number | null;
  averageScore: number | null;
}
export interface HrLearningReport {
  courses: HrLearningReportRow[];
  paths: { id: string; title: string; active: number; done: number }[];
}
export interface HrLearningCourseResults {
  courseId: string;
  title: string;
  people: {
    recordId: string;
    person: HrOrgPerson;
    state: HrTrainingState;
    share: HrLearningShare;
    certificateId: string | null;
    quizzes: { lessonId: string; title: string; attempts: number; attemptsLeft: number | null; best: number | null; passed: boolean; latestAttemptId: string | null }[];
  }[];
}
export const hrLearningMoreAttemptsSchema = hrStrictObject({ recordId: id, lessonId: id, reason: hrPlainText("Say why.", 300) });

/* ---------- AI drafts ---------- */

export const hrLearningDraftKinds = ["OUTLINE", "QUESTIONS"] as const;
export type HrLearningDraftKind = (typeof hrLearningDraftKinds)[number];
export const hrLearningDraftFormSchema = hrStrictObject({ kind: z.enum(hrLearningDraftKinds, "Choose what to draft."), title: hrPlainText("Give the draft a name.", 80) });
export const hrLearningOutlineSchema = hrStrictObject({
  sections: z
    .array(hrStrictObject({ title: hrPlainText("Name the section.", 150), lessons: z.array(hrStrictObject({ title: hrPlainText("Name the lesson.", 150), body: hrPlainText("Write the text of the lesson.", HR_LEARNING_TEXT_MAX) })).min(1, "A section needs a lesson.").max(12) }))
    .min(1, "The outline is empty.")
    .max(12)
});
export type HrLearningOutline = z.infer<typeof hrLearningOutlineSchema>;
export const hrLearningDraftQuestionsSchema = hrStrictObject({ questions: z.array(hrLearningQuestionSchema).min(1, "There is no question left.").max(20) });
export type HrLearningDraftQuestions = z.infer<typeof hrLearningDraftQuestionsSchema>;
/** Taking a draft over: what a person read and changed is sent back whole. An outline goes into a course that isn't published. */
export const hrLearningApplySchema = z.discriminatedUnion("kind", [
  hrStrictObject({ kind: z.literal("OUTLINE"), version: hrSeenVersion, courseId: id, courseVersion: hrSeenVersion, outline: hrLearningOutlineSchema }),
  hrStrictObject({ kind: z.literal("QUESTIONS"), version: hrSeenVersion, questions: hrLearningDraftQuestionsSchema.shape.questions })
]);
export interface HrLearningDraftView {
  id: string;
  version: number;
  kind: HrLearningDraftKind;
  title: string;
  createdAt: string;
  outline: HrLearningOutline | null;
  questions: HrLearningQuestionInput[] | null;
}
export const HR_LEARNING_DRAFT_NOTE = "AI wrote this from your document. It can be wrong: read all of it, and change what isn't right, before you take it over.";

/* ---------- Settings ---------- */

export const hrLearningSettingsSchema = hrStrictObject({
  version: hrSeenVersion,
  /** What a new quiz starts with. */
  passPercent: hrWholeNumber(1, 100),
  attempts: hrWholeNumber(1, 20).nullable(),
  /** The right answers after a quiz that is passed, and which questions were wrong when no attempt is left. */
  showAnswers: z.boolean(),
  managerSuggestions: z.boolean()
});
export type HrLearningSettings = z.infer<typeof hrLearningSettingsSchema>;
export const HR_DEFAULT_LEARNING_SETTINGS: HrLearningSettings = { version: 0, passPercent: 80, attempts: 3, showAnswers: true, managerSuggestions: true };

/* ---------- SCORM 1.2 ---------- */

/** What a package may report. Everything else it sends is dropped. */
export const hrLearningScormCommitSchema = z.object({
  status: z.enum(["passed", "completed", "failed", "incomplete", "browsed", "not attempted"]).optional(),
  score: z.number().min(0).max(100).optional(),
  location: z.string().max(255).optional(),
  suspend: z.string().max(64_000).optional()
});
export type HrLearningScormCommit = z.infer<typeof hrLearningScormCommitSchema>;
