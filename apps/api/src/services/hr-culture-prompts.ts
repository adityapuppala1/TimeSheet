/**
 * The prompts and answer checks of two helpers: the wording of an announcement, and the themes of what people wrote in a survey. A leaf
 * like hr-exit-prompts.ts, whose themes check the second one uses: two answers behind a theme, and nothing that repeats eight words.
 */
import { HR_ANNOUNCEMENT_BODY_MAX, type HrAnnouncementTone } from "@timesheet/shared";
import { acceptHrLeaverThemes, type HrThemeFound } from "./hr-exit-prompts.js";
import { data, DATA_RULE, inventsContact, plain, quoted } from "./hr-support-prompts.js";

export const HR_ANNOUNCEMENT_WORDING_FEATURE = "hr_announcement_wording";
export const HR_SURVEY_THEMES_FEATURE = "hr_survey_themes";

export const HR_ANNOUNCEMENT_WORDING_JSON_SCHEMA: Record<string, unknown> = { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false };

const TONES: Record<HrAnnouncementTone, string> = {
  CLEARER: "Make it clearer: short sentences, common words, the most important thing first.",
  SHORTER: "Make it shorter: keep every fact people need, leave out the rest.",
  FRIENDLIER: "Make it friendlier: warm and plain, without exclamation marks or slang."
};

export function buildHrAnnouncementWordingPrompt(body: string, tone: HrAnnouncementTone): string {
  return [
    "Below is an announcement that HR of a company wrote for its people. Write it again in other words.",
    `- ${TONES[tone]}`,
    "- Keep the language it is written in, every date, number, name and link, and what people are asked to do.",
    "- Add nothing: no fact, promise, reason or greeting that is not in the text.",
    DATA_RULE,
    "",
    ...data(body.split("\n")),
    "",
    'Output JSON only: {"text":"..."}. Plain text with line breaks: no Markdown.'
  ].join("\n");
}

const numbersOf = (text: string) => text.match(/\d+/g) ?? [];
/** Dropped when it holds a number, a link or an address the text does not have. */
export function acceptHrAnnouncementWording(raw: unknown, given: string): string | null {
  const { text } = (raw ?? {}) as { text?: unknown };
  if (typeof text !== "string") return null;
  const wording = plain(text);
  const known = new Set(numbersOf(given));
  const invents = numbersOf(wording).some((n) => !known.has(n)) || inventsContact(wording, given);
  return wording === "" || wording.length > HR_ANNOUNCEMENT_BODY_MAX || invents ? null : wording;
}

export function buildHrSurveyThemesPrompt(question: string, texts: readonly string[]): string {
  return [
    "Below are numbered answers that people gave to one question of a survey at work. Group what several of them say.",
    `The question: ${quoted(question, 300)}`,
    "- At most 6 themes. Each needs at least two different answers behind it: list their numbers.",
    "- A title of at most 6 words, and one or two plain sentences about what people say.",
    "- In your own words. Never quote, never describe one person, and leave out names, teams, dates and places.",
    "- Say only what the answers say. No blame, and no guess about who wrote what.",
    DATA_RULE,
    "",
    ...data(texts.map((t, i) => `Answer ${i + 1}: ${quoted(t, 2000)}`)),
    "",
    'Output JSON only: {"themes":[{"title":"...","detail":"...","interviews":[1,2]}]}. "interviews" are the numbers of the answers. Plain text: no Markdown, no links.'
  ].join("\n");
}
export const acceptHrSurveyThemes = (raw: unknown, texts: readonly string[]): HrThemeFound[] => acceptHrLeaverThemes(raw, texts.map((t) => ({ mainReason: "", texts: [t] })));
