/**
 * The prompts, answer shapes and answer checks of the two helpers for leavers (programme phase 8 D25): a handover note for a ticket or a
 * project, and the themes of many exit interviews. A leaf like hr-support-prompts.ts.
 *
 * Everything typed by people is data between tags, and every answer is checked in code: a note only for an item that was sent, a theme only
 * with two interviews behind it, and nothing that repeats eight words in a row.
 */
import { data, DATA_RULE, inventsContact, oneLine, plain, quoted } from "./hr-support-prompts.js";

export const HR_EXIT_HANDOVER_FEATURE = "hr_exit_handover";
export const HR_EXIT_THEMES_FEATURE = "hr_exit_themes";

/* ---------- Handover notes ---------- */

export type HrHandoverFacts = { kind: "TICKET"; title: string; status: string; priority: string; text: string } | { kind: "PROJECT"; title: string };

export const HR_EXIT_HANDOVER_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    notes: { type: "array", items: { type: "object", properties: { item: { type: "integer" }, note: { type: "string" } }, required: ["item", "note"], additionalProperties: false } }
  },
  required: ["notes"],
  additionalProperties: false
};

const itemLines = (item: HrHandoverFacts, i: number): string[] =>
  item.kind === "PROJECT"
    ? [`Item ${i + 1}, a project: ${quoted(item.title, 200)}`, ""]
    : [`Item ${i + 1}, a ticket: ${quoted(item.title, 200)}`, `Status ${item.status}, priority ${item.priority}`, `Description: ${quoted(item.text, 500)}`, ""];

export function buildHrHandoverPrompt(items: readonly HrHandoverFacts[]): string {
  return [
    "Work items get a new owner. For each numbered item below, draft a short note that helps the new owner to go on with it.",
    "- One or two plain sentences, at most 50 words: what it is about, where it stands, and what to look at first.",
    "- Use only what the item says. Never guess, and never say who had it, who should take it, or why it changes hands.",
    "- An item that says too little gets no note.",
    DATA_RULE,
    "",
    ...data(items.flatMap(itemLines)),
    "",
    'Output JSON only: {"notes":[{"item":1,"note":"..."}]}. Plain text: no Markdown, no links.'
  ].join("\n");
}

/** By index: at most one note each, `max` characters. */
export function acceptHrHandoverNotes(raw: unknown, items: readonly HrHandoverFacts[], max: number): Map<number, string> {
  const { notes } = (raw ?? {}) as { notes?: unknown };
  const out = new Map<number, string>();
  for (const entry of Array.isArray(notes) ? notes : []) {
    const { item, note } = (entry ?? {}) as { item?: unknown; note?: unknown };
    const facts = typeof item === "number" && Number.isInteger(item) ? items[item - 1] : undefined;
    if (!facts || typeof note !== "string" || out.has((item as number) - 1)) continue;
    const text = oneLine(note).slice(0, max);
    const given = facts.kind === "TICKET" ? `${facts.title}\n${facts.text}` : facts.title;
    if (text !== "" && !inventsContact(text, given)) out.set((item as number) - 1, text);
  }
  return out;
}

/* ---------- Themes ---------- */

export interface HrInterviewText {
  mainReason: string;
  texts: string[];
}
export interface HrThemeFound {
  title: string;
  detail: string;
  /** How many interviews are behind it. Never leaves the server. */
  count: number;
}
const MAX_THEMES = 6;
const REPEATED_WORDS = 8;

export const HR_EXIT_THEMES_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    themes: {
      type: "array",
      items: { type: "object", properties: { title: { type: "string" }, detail: { type: "string" }, interviews: { type: "array", items: { type: "integer" } } }, required: ["title", "detail", "interviews"], additionalProperties: false }
    }
  },
  required: ["themes"],
  additionalProperties: false
};

export function buildHrLeaverThemesPrompt(interviews: readonly HrInterviewText[]): string {
  return [
    "Below are numbered answers that people gave when they left a company. Group what several of them say.",
    `- At most ${MAX_THEMES} themes. Each needs at least two different answers behind it: list their numbers.`,
    "- A title of at most 6 words, and one or two plain sentences about what the company could look at.",
    "- In your own words. Never quote, never describe one person, and leave out names, teams, dates and places.",
    "- Say only what the answers say. No blame, no advice about any person.",
    DATA_RULE,
    "",
    ...data(interviews.flatMap((it, i) => [`Answer ${i + 1}, main reason: ${it.mainReason}`, ...it.texts.map((t) => quoted(t, 2000)), ""])),
    "",
    'Output JSON only: {"themes":[{"title":"...","detail":"...","interviews":[1,2]}]}. Plain text: no Markdown, no links.'
  ].join("\n");
}

const wordsOf = (text: string) => text.toLocaleLowerCase("en").match(/[\p{L}\p{N}]+/gu) ?? [];
const runsOf = (words: readonly string[]) => Array.from({ length: Math.max(0, words.length - REPEATED_WORDS + 1) }, (_, i) => words.slice(i, i + REPEATED_WORDS).join(" "));

/** Drops a theme that repeats eight words in a row of any answer, or has fewer than two answers behind it. */
export function acceptHrLeaverThemes(raw: unknown, interviews: readonly HrInterviewText[]): HrThemeFound[] {
  const { themes } = (raw ?? {}) as { themes?: unknown };
  const given = interviews.flatMap((i) => i.texts).join("\n");
  const said = new Set(interviews.flatMap((i) => i.texts.flatMap((t) => runsOf(wordsOf(t)))));
  const out: HrThemeFound[] = [];
  for (const entry of Array.isArray(themes) ? themes : []) {
    const { title, detail, interviews: from } = (entry ?? {}) as { title?: unknown; detail?: unknown; interviews?: unknown };
    if (typeof title !== "string" || typeof detail !== "string" || !Array.isArray(from)) continue;
    const count = new Set(from.filter((n) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= interviews.length)).size;
    const theme = { title: oneLine(title).slice(0, 80), detail: plain(detail).slice(0, 400), count };
    const text = `${theme.title}\n${theme.detail}`;
    const repeats = [theme.title, theme.detail].some((t) => runsOf(wordsOf(t)).some((run) => said.has(run)));
    if (count < 2 || theme.title === "" || theme.detail === "" || repeats || inventsContact(text, given)) continue;
    out.push(theme);
  }
  return out.sort((a, b) => b.count - a.count).slice(0, MAX_THEMES);
}
