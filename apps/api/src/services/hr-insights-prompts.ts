/**
 * The prompts, answer shapes and answer checks of the insight helpers (programme phase 9 D19 to D21): the brief, reminder drafts, and a
 * question about the figures on a page. A leaf like hr-support-prompts.ts.
 *
 * The model gets counts, due dates and fixed words, never a person. Every answer is checked in code: a number or a date that was not given
 * for that very point, and the text is dropped.
 */
import { data, DATA_RULE, inventsContact, oneLine, quoted } from "./hr-support-prompts.js";

export const HR_BRIEFING_FEATURE = "hr_briefing";
export const HR_REPORT_QUESTION_FEATURE = "hr_report_question";

/* ---------- Numbers and dates ---------- */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const NUMBER_WORDS = new Map(WORDS.map((word, i) => [word, String(i)]));
/** Numbers in words that no check can follow: an answer with one is dropped. */
const VAGUE_WORDS = "thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands lakh lakhs crore crores million millions dozen dozens half third double twice triple percent".split(" ");
const isVague = (text: string) => text.includes("%") || /per cent/i.test(text) || (text.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => VAGUE_WORDS.includes(w));
const WEEKDAYS = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b/i;
const MONTH_FORMS = MONTHS.flatMap((m) => [m, m.slice(0, 4), m.slice(0, 3)]).join("|");
const MONTH_NAMES = new RegExp(String.raw`\b(?:${MONTH_FORMS})\b`);
const DIGITS = /\d+(?:[.,]\d+)*/g;
/** "1,204" and "12.50" as "1204" and "12.5". */
const canonical = (n: string) => {
  const value = Number(n.replaceAll(",", ""));
  return Number.isFinite(value) ? String(value) : n;
};
/** "this one", "no one", "one of them": no count. */
const PRONOUN_ONE = /\b(?:no|each|every|any|this|that|which|the|another) one\b|\bone (?:of|another)\b/g;
const TWENTY_AND = /\btwenty[ -](one|two|three|four|five|six|seven|eight|nine)\b/g;
/** Every number, in digits or in words. */
export function numbersIn(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .replaceAll(PRONOUN_ONE, " ")
      .replaceAll(TWENTY_AND, (_m, unit: string) => ` ${20 + WORDS.indexOf(unit)} `)
      .match(/[a-z]+|\b2\d\b/g) ?? [];
  return [...(text.match(DIGITS) ?? []).map(canonical), ...words.flatMap((w) => NUMBER_WORDS.get(w) ?? (w.startsWith("2") ? [w] : []))];
}

/** "22 December 2026" from "2026-12-22". */
const longDay = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
/** The text without this one date, however it is commonly written. */
function withoutDate(text: string, due: string | null): string {
  if (due === null) return text;
  const [day, month, year] = longDay(due).split(" ");
  const forms = [`${day} ${month} ${year}`, `${month} ${day}, ${year}`, `${month} ${day} ${year}`, `${day} ${month}`, `${month} ${day}`, due];
  return forms.reduce((rest, form) => rest.replaceAll(new RegExp(String.raw`(?<!\d)${form}(?!\d)`, "g"), " "), text);
}

/* ---------- The brief and the reminders ---------- */

export interface HrBriefFact {
  code: string;
  /** "4 joining tasks are overdue". */
  text: string;
  count: number;
  due: string | null;
}
export interface HrBriefPoint {
  code: string;
  text: string;
}
const POINTS = 3;
const POINT_MAX = 220;

export const HR_BRIEF_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { points: { type: "array", items: { type: "object", properties: { code: { type: "string" }, text: { type: "string" } }, required: ["code", "text"], additionalProperties: false } } },
  required: ["points"],
  additionalProperties: false
};
const dueText = (due: string | null) => (due === null ? "" : `, the nearest due date is ${longDay(due)}`);
const factLines = (facts: readonly HrBriefFact[]) => facts.map((f) => `${f.code}: ${f.text}${dueText(f.due)}`);
const COMMON = [
  "- Use only the facts below. A point is about one fact, with its code. Never join two facts, and never compare them.",
  "- Write a number or a date only as it stands in that fact, in digits. No other number, percentage, weekday or date.",
  "- Never guess a reason, name nobody and no team, and suggest nothing about a person."
];
const OUTPUT = 'Output JSON only: {"points":[{"code":"...","text":"..."}]}. Plain text: no Markdown, no links.';

export const buildHrBriefPrompt = (facts: readonly HrBriefFact[]): string =>
  [`Write a short brief for a personnel office from the facts below: the ${POINTS} that matter most today, the most urgent first.`, "- One plain sentence each, at most 25 words: what is waiting, and until when.", ...COMMON, "", "Facts:", ...factLines(facts), "", OUTPUT].join("\n");

export const buildHrRemindersPrompt = (facts: readonly HrBriefFact[]): string =>
  ["For each fact below, draft a friendly reminder to the people who have to act on it.", "- One or two plain sentences, at most 40 words. Speak to the reader as \"you\", who may have only a part of it.", "- Leave the total number out: the reader has their own list.", ...COMMON, "", "Facts:", ...factLines(facts), "", OUTPUT].join("\n");

/** Whether every number and date in the text is this fact's. */
export function saysOnlyFact(text: string, fact: Pick<HrBriefFact, "count" | "due">): boolean {
  if (isVague(text) || WEEKDAYS.test(text)) return false;
  const rest = withoutDate(text, fact.due);
  return !MONTH_NAMES.test(rest) && numbersIn(rest).every((n) => n === String(fact.count));
}

/** The points that name a given fact and say nothing that was not given, one a fact. */
export function acceptHrPoints(raw: unknown, facts: readonly HrBriefFact[], max = POINT_MAX): HrBriefPoint[] {
  const { points } = (raw ?? {}) as { points?: unknown };
  const out: HrBriefPoint[] = [];
  for (const entry of Array.isArray(points) ? points : []) {
    const { code, text } = (entry ?? {}) as { code?: unknown; text?: unknown };
    const fact = facts.find((f) => f.code === code);
    if (!fact || typeof text !== "string" || out.some((p) => p.code === fact.code)) continue;
    const said = oneLine(text);
    if (said === "" || said.length > max || inventsContact(said, "") || !saysOnlyFact(said, fact)) continue;
    out.push({ code: fact.code, text: said });
  }
  return out.slice(0, POINTS);
}

/* ---------- A question about a page ---------- */

/** One line of the page. `name` can hold a job title or a department, which people typed: a number in it is no figure. */
export interface HrAskRow {
  label: string;
  /** "Department: Sales". */
  name: string;
  /** "People: 1204; Joined: 3". */
  figures: string;
}
const NAME_MAX = 200;
const rowText = (r: HrAskRow) => `${r.name.slice(0, NAME_MAX)}; ${r.figures}`;
export const HR_REPORT_QUESTION_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { found: { type: "boolean" }, answer: { type: "string" }, rows: { type: "array", items: { type: "integer" } } },
  required: ["found", "answer", "rows"],
  additionalProperties: false
};
export function buildHrReportQuestionPrompt(page: string, question: string, rows: readonly HrAskRow[]): string {
  return [
    "Somebody asks about the figures on a page of a personnel system. Answer from the numbered rows below and nothing else.",
    "- One to three plain sentences. List the numbers of the rows you used.",
    "- Write every number exactly as it stands in one of those rows. Never add up, subtract, average or estimate.",
    "- If the rows do not hold the answer, set found to false. Never guess.",
    "- Never predict who will leave, never rank or judge people, and never suggest a decision about a person: set found to false.",
    DATA_RULE,
    "",
    ...data([`Page: ${quoted(page, 200)}`, `Question: ${quoted(question, 300)}`, ...rows.map((r, i) => `Row ${i + 1}: ${quoted(rowText(r), 600)}`)]),
    "",
    'Output JSON only: {"found":true,"answer":"...","rows":[1]}. Plain text: no Markdown, no links.'
  ].join("\n");
}

export type HrAskFound = { found: false } | { found: true; answer: string; rows: number[] };
const ANSWER_MAX = 700;
const MAX_ROWS_NAMED = 8;

const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
/** The text without these words, whole and in any case. */
const without = (text: string, words: readonly string[]): string =>
  [...words].sort((a, b) => b.length - a.length).reduce((rest, w) => rest.replaceAll(new RegExp(String.raw`(?<![\p{L}\p{N}])${escaped(w)}(?![\p{L}\p{N}])`, "giu"), " "), text);
/** The days of the page's title, however they are commonly written: they say which period it is, and are no figures. */
function titleDays(page: string): string[] {
  const iso = [...page.matchAll(/\d{4}-\d{2}-\d{2}/g)].map(([day]) => day);
  const written = [...iso.map(longDay), ...(page.match(new RegExp(String.raw`\b\d{1,2} (?:${MONTHS.join("|")})(?: \d{4})?`, "g")) ?? [])].map((d) => d.split(" "));
  const years = [...new Set(written.flatMap(([, , year]) => year ?? []))];
  const days = written.flatMap(([day, month]) => [`${day} ${month}`, `${month} ${day}`]);
  const withYear = years.flatMap((y) => [...days.flatMap((d) => [`${d} ${y}`, `${d}, ${y}`]), ...written.map(([, month]) => `${month} ${y}`)]);
  return [...iso, ...withYear, ...days];
}

/** null: no usable answer. At most the first eight rows it names count. A number that is not in a row it names makes the whole answer unusable. */
export function acceptHrReportAnswer(raw: unknown, page: string, rows: readonly HrAskRow[]): HrAskFound | null {
  const { found, answer, rows: named } = (raw ?? {}) as { found?: unknown; answer?: unknown; rows?: unknown };
  if (found === false) return { found: false };
  if (found !== true || typeof answer !== "string" || !Array.isArray(named)) return null;
  const used = [...new Set(named.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= rows.length))].slice(0, MAX_ROWS_NAMED).map((n) => rows[n - 1]);
  const said = oneLine(answer);
  if (used.length === 0 || said === "" || said.length > ANSWER_MAX) return null;
  const given = [page, ...used.flatMap((r) => [r.name, r.figures])].join("\n");
  // What the page and its rows are called may be repeated word for word; every other number has to be a figure of a row.
  const names = used.flatMap((r) => r.name.split(/[:;,] /)).filter((w) => /\p{L}/u.test(w));
  const rest = without(said, [...titleDays(page), ...names]);
  const known = new Set(numbersIn(used.map((r) => r.figures).join("\n")));
  const months = new Set(given.match(new RegExp(MONTH_NAMES.source, "g")) ?? []);
  const invented = numbersIn(rest).some((n) => !known.has(n)) || (said.match(new RegExp(MONTH_NAMES.source, "g")) ?? []).some((m) => !months.has(m));
  // "half" or "twice" is a sum nobody can check; "%" stands behind a number that was checked.
  const vague = isVague(rest.replaceAll(/(\d)\s?(?:%|percent|per cent)/gi, "$1"));
  if (invented || vague || inventsContact(said, given)) return null;
  return { found: true, answer: said, rows: used.map((r) => rows.indexOf(r)) };
}
