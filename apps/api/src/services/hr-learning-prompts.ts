/**
 * The prompts and answer checks of the course drafts: an outline with text lessons, or questions with answers, from a document of the
 * company. A leaf like hr-culture-prompts.ts. The document is data between tags. What comes back is checked against the same rules as what
 * a person types, and a link, an address or a phone number the document does not have is dropped. Nothing is used until a person takes it over.
 */
import { hrLearningOutlineSchema, hrLearningQuestionSchema, type HrLearningDraftKind, type HrLearningOutline, type HrLearningQuestionInput } from "@timesheet/shared";
import { data, DATA_RULE, inventsContact, oneLine, plain, quoted } from "./hr-support-prompts.js";

export const HR_COURSE_DRAFT_FEATURE = "hr_course_draft";
const TEXT = { type: "string" } as const;
const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items: Record<string, unknown>) => ({ type: "array", items });

export const HR_COURSE_DRAFT_JSON_SCHEMAS: Record<HrLearningDraftKind, Record<string, unknown>> = {
  OUTLINE: object({ sections: list(object({ title: TEXT, lessons: list(object({ title: TEXT, body: TEXT })) })) }),
  QUESTIONS: object({ questions: list(object({ topic: TEXT, kind: { type: "string", enum: ["SINGLE", "MULTIPLE", "TRUE_FALSE"] }, text: TEXT, options: list(object({ text: TEXT, correct: { type: "boolean" } })), explanation: TEXT })) })
};

const TASK: Record<HrLearningDraftKind, readonly string[]> = {
  OUTLINE: [
    "Below is a document of a company. Draft a short course from it for the people who work there.",
    "- 2 to 6 sections with 1 to 4 lessons each. A lesson has a title and a text of 80 to 300 words.",
    "- Plain text with line breaks: no Markdown, no pictures, no links that are not in the document."
  ],
  QUESTIONS: [
    "Below is a document of a company. Draft 5 to 10 questions that check whether somebody has understood it.",
    "- SINGLE has one right answer of 3 or 4. MULTIPLE has at least one right answer of 3 to 6. TRUE_FALSE has two answers.",
    "- The wrong answers are believable, and clearly wrong for somebody who knows the document. No trick questions.",
    "- topic: a few words. explanation: one sentence that says why, from the document."
  ]
};
export function buildHrCourseDraftPrompt(kind: HrLearningDraftKind, title: string, text: string): string {
  return [
    ...TASK[kind],
    `The name of the draft: ${quoted(title, 80)}`,
    "- Use only what the document says. Add no rule, number, date or name of your own. Write in the language of the document.",
    "- Leave out names, contact details and facts about single people.",
    DATA_RULE,
    "",
    ...data(text.split("\n")),
    "",
    "Output JSON only, in the shape you were given."
  ].join("\n");
}

const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => v !== null && typeof v === "object") : []);

/** Lessons and sections that break a rule are left out. null: nothing is left. */
export function acceptHrCourseOutline(raw: unknown, given: string): HrLearningOutline | null {
  const sections = listOf((raw as { sections?: unknown } | null)?.sections).slice(0, 12).flatMap((s) => {
    const lessons = listOf(s.lessons)
      .map((l) => ({ title: oneLine(textOf(l.title)).slice(0, 150), body: plain(textOf(l.body)) }))
      .filter((l) => l.title !== "" && l.body !== "" && !inventsContact(`${l.title}\n${l.body}`, given))
      .slice(0, 12);
    const title = oneLine(textOf(s.title)).slice(0, 150);
    return title === "" || lessons.length === 0 || inventsContact(title, given) ? [] : [{ title, lessons }];
  });
  return hrLearningOutlineSchema.safeParse({ sections }).data ?? null;
}
/** A question that would not be accepted from a person is not accepted here. */
export function acceptHrCourseQuestions(raw: unknown, given: string): HrLearningQuestionInput[] {
  return listOf((raw as { questions?: unknown } | null)?.questions)
    .flatMap((q) => {
      const options = listOf(q.options).map((o) => ({ text: oneLine(textOf(o.text)), correct: o.correct === true }));
      const question = hrLearningQuestionSchema.safeParse({ topic: oneLine(textOf(q.topic)).slice(0, 80), kind: q.kind, text: plain(textOf(q.text)), options, explanation: plain(textOf(q.explanation)) });
      return question.success && !inventsContact([question.data.text, question.data.explanation, ...options.map((o) => o.text)].join("\n"), given) ? [question.data] : [];
    })
    .slice(0, 20);
}
