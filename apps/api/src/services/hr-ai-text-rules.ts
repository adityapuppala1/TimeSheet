/**
 * What may go to a model from what people type to HR: the HR desk (programme phase 7 D30) and the joiner page (phase 5 D21) share it.
 * Rules in code, not a request to the model: a fixed list cannot catch everything, and the pages say so. PURE.
 */
import { hrSoundsPrivate } from "@timesheet/shared";

const REMOVED = "[removed]";
const EMAIL = /[^\s@<>()[\],;:"'|]{1,200}@[^\s@<>()[\],;:"'|]{1,255}/gu;
const PAN = /(?<![A-Z0-9])[A-Z]{5}[ -]?\d{4}[ -]?[A-Z](?![A-Z0-9])/giu;
const IFSC = /(?<![A-Z0-9])[A-Z]{4}0[A-Z0-9]{6}(?![A-Z0-9])/giu;
/** Eight digits or more, however they are spaced: phone, card, bank account, Aadhaar and UAN numbers. */
const DIGIT_RUN = /(?<![\p{L}\p{N}])\+?\(?\d(?:[ .\-()/]{0,2}\d){7,}(?![\p{L}\p{N}])/gu;
const DAY = String.raw`(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})`;
const DATES_ONLY = new RegExp(String.raw`^\(?${DAY}(?:[ \-–/]{1,3}${DAY})?\)?$`, "u");

/** Emails, and numbers that could be a phone, bank, card, PAN, Aadhaar or UAN number, each replaced by what `put` makes of it. Dates stay. */
export const replaceIdentifiers = (text: string, put: (found: string) => string): string =>
  text
    .normalize("NFKC")
    .replaceAll(EMAIL, (m) => put(m))
    .replaceAll(PAN, (m) => put(m))
    .replaceAll(IFSC, (m) => put(m))
    .replaceAll(DIGIT_RUN, (m) => (DATES_ONLY.test(m.trim()) ? m : put(m)));
export const redactHrSupportText = (text: string): string => replaceIdentifiers(text, () => REMOVED);

/** Beginnings of words about somebody's own health. Broad on purpose; "medical insurance" and "sick leave" are not among them. */
const HEALTH_STEMS = [
  "diagnos", "cancer", "tumor", "tumour", "chemo", "dialys", "diabet", "epilep", "asthma", "pregnan", "miscarr", "abortion", "ivf", "depress", "anxiety", "psychiat",
  "psycholog", "therap", "suicid", "addict", "rehab", "surger", "transplant", "hospitali", "disab", "disorder", "illness", "disease", "infect", "covid", "hiv", "tubercul", "stroke"
];
const wordsOf = (text: string) => text.toLocaleLowerCase("en").split(/[^a-z]+/);
export const hrSoundsLikeHealth = (text: string): boolean => wordsOf(text).some((w) => HEALTH_STEMS.some((stem) => w.startsWith(stem)));

/** Whether a text may go to a model at all. */
export function hrTextRefusal(text: string): "PRIVATE" | "HEALTH" | null {
  if (hrSoundsPrivate(text)) return "PRIVATE";
  return hrSoundsLikeHealth(text) ? "HEALTH" : null;
}
