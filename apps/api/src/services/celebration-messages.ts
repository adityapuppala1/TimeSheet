/**
 * V28 Celebrations page: the words. Pure functions only — the storage, the lease and the model call
 * live in celebrations.service.ts and ai.service.ts#generateCelebrationMessage.
 *
 *   - What the model is told: a first name (letters only), the occasion and a tone. For an
 *     anniversary the occasion carries the years of service. Never a birth date, a birth year or
 *     an age; nothing here even receives one.
 *   - What is accepted back: plain text within length limits. A birthday message that mentions an
 *     age (a number, "turning", "years old", "older") is refused and a template is used instead, so
 *     an edited prompt or a creative model still cannot put an age on the page.
 *   - The fallback: hand-written templates, picked at random, for when AI is off, over budget or
 *     fails. They follow the same tone rules.
 */

export type CelebrationKind = "BIRTHDAY" | "ANNIVERSARY";

export interface CelebrationCopy {
  short: string;
  special: string;
}

export const SHORT_MAX = 160;
export const SPECIAL_MAX = 600;

/** "Asha Rao" → "Asha". Letters, marks, hyphens and apostrophes only, so a name cannot carry an
 *  instruction into the prompt; "your colleague" when nothing usable is left. */
export function safeFirstName(name: string | null | undefined): string {
  const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  const cleaned = first.normalize("NFC").replace(/[^\p{L}\p{M}'’-]/gu, "").slice(0, 40);
  return cleaned.length >= 1 ? cleaned : "your colleague";
}

export type AnniversaryTone = "WELCOME" | "MILESTONE" | "LEGACY" | "STEADY";

/** 1st year = welcome, 5 = milestone, 10 and up = legacy, anything else = steady appreciation. */
export function anniversaryTone(years: number): AnniversaryTone {
  if (years >= 10) return "LEGACY";
  if (years === 5) return "MILESTONE";
  if (years <= 1) return "WELCOME";
  return "STEADY";
}

/** The tone line for the prompt. */
export function toneFor(kind: CelebrationKind, years?: number): string {
  if (kind === "BIRTHDAY") return "warm and celebratory, about the day itself; never mention age or how old they are";
  return {
    WELCOME: "a warm welcome: their first year with the team, glad they joined",
    MILESTONE: "a milestone: proud and celebratory, five years is a real achievement",
    LEGACY: "legacy: respectful and grateful for a long contribution to the team",
    STEADY: "appreciative and encouraging, thanking them for another year"
  }[anniversaryTone(years ?? 1)];
}

/** The occasion in words. Years of service for an anniversary; nothing numeric for a birthday. */
export function occasionFor(kind: CelebrationKind, years?: number): string {
  if (kind === "BIRTHDAY") return "birthday";
  const n = Math.max(1, years ?? 1);
  return `work anniversary: ${n} ${n === 1 ? "year" : "years"} with the company`;
}

const AGE_WORDS = /\b(turn(s|ing)?|years? old|older|age[ds]?|aging|ageing|birth ?year|born in)\b/i;

/** Cleans one line of model output: no markdown, no wrapping quotes, single spaces. */
function tidy(line: string): string {
  let out = line.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const QUOTES = "\"'\u201C\u201D\u2018\u2019";
  while (out && QUOTES.includes(out[0])) out = out.slice(1);
  while (out && QUOTES.includes(out[out.length - 1])) out = out.slice(0, -1);
  return out.trim();
}

/**
 * Model text → { short, special }, or null when it is not fit to show. Expects "SHORT: …" and
 * "MESSAGE: …" lines but tolerates a model that drops the labels (first line short, the rest the
 * message), because the prompt is admin-editable.
 */
export function parseCelebrationCopy(text: string, kind: CelebrationKind, years?: number): CelebrationCopy | null {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const isLabel = (l: string, label: string) => new RegExp(`^\\**${label}\\**\\s*:`, "i").test(l);
  const anyLabel = (l: string) => isLabel(l, "SHORT") || isLabel(l, "MESSAGE");
  // "SHORT: text" on one line, or the label alone with its text on the lines after it, up to the
  // next label — a model that answers "SHORT:\nHappy…" must not store the word "SHORT:" as the note.
  const labelled = (label: string) => {
    const at = lines.findIndex((l) => isLabel(l, label));
    if (at < 0) return null;
    const rest = tidy(lines[at].replace(/^[^:]*:/, ""));
    if (rest) return rest;
    const after: string[] = [];
    for (const l of lines.slice(at + 1)) {
      if (anyLabel(l)) break;
      after.push(l);
    }
    return tidy(after.join(" ")) || null;
  };
  let short = labelled("SHORT");
  let special = labelled("MESSAGE");
  if (!short && !special) {
    if (lines.every(anyLabel)) return null; // labels and nothing else
    short = tidy(lines[0]);
    special = tidy(lines.slice(1).join(" ")) || short;
  }
  if (!short && special) short = special.split(/(?<=[.!])\s/)[0] ?? special;
  if (!special) special = short;
  if (!short || !special) return null;
  const copy = { short: short.slice(0, SHORT_MAX), special: special.slice(0, SPECIAL_MAX) };
  return acceptable(copy, kind, years) ? copy : null;
}

/** The rule the page relies on, applied to every model answer before it is stored. */
export function acceptable(copy: CelebrationCopy, kind: CelebrationKind, years?: number): boolean {
  const all = `${copy.short} ${copy.special}`;
  if (copy.short.length < 3 || copy.special.length < 3) return false;
  // A four-digit number is a year; there is no year on this page.
  if (/\b(19|20)\d{2}\b/.test(all)) return false;
  if (kind === "BIRTHDAY") return !/\d/.test(all) && !AGE_WORDS.test(all);
  // An anniversary may name its own years of service and no other number.
  const numbers = all.match(/\d+/g) ?? [];
  return numbers.every((n) => Number(n) === (years ?? -1));
}

/* ------------------------------------------------------------------ *
 * Hand-written fallbacks
 * ------------------------------------------------------------------ */

type Template = (name: string, years: number) => CelebrationCopy;

const BIRTHDAY: Template[] = [
  (n) => ({ short: `Happy birthday, ${n}! Wishing you a wonderful day.`, special: `Happy birthday, ${n}! We hope today brings you plenty of laughter, good food and time with the people you love. Thank you for everything you bring to the team.` }),
  (n) => ({ short: `Happy birthday, ${n}, from all of us!`, special: `Wishing you a very happy birthday, ${n}. May the year ahead be full of good moments, new adventures and well-earned rest. The team is lucky to have you.` }),
  (n) => ({ short: `Have a brilliant birthday, ${n}!`, special: `Happy birthday, ${n}! Take a moment today to celebrate yourself. Your kindness and energy make work better for everyone around you.` }),
  (n) => ({ short: `Cake o'clock: happy birthday, ${n}!`, special: `Happy birthday, ${n}! Here's to a day that's as bright as the difference you make to this team, and to a fantastic year ahead.` })
];

const ANNIVERSARY: Record<AnniversaryTone, Template[]> = {
  WELCOME: [
    (n) => ({ short: `Happy first work anniversary, ${n}!`, special: `One year already, ${n}! Thank you for everything you've brought to the team since you joined. We're so glad you're here, and we're looking forward to the year ahead together.` }),
    (n) => ({ short: `One year with us. Welcome, again, ${n}!`, special: `Happy first anniversary, ${n}. It's been a year of learning, building and settling in, and you've made it look easy. Here's to many more.` })
  ],
  MILESTONE: [
    (n) => ({ short: `Five years, ${n}! What a milestone.`, special: `Congratulations on five years, ${n}! That's a real milestone, and the team is better for every one of them. Thank you for your commitment, your ideas and your good humour.` }),
    (n) => ({ short: `Happy 5-year anniversary, ${n}!`, special: `Five years with the company, ${n}! Thank you for the care and craft you bring every day. Here's to celebrating this milestone and to everything still to come.` })
  ],
  LEGACY: [
    (n, y) => ({ short: `${y} years with us. Thank you, ${n}!`, special: `${y} years, ${n}! Few people shape a team the way you have. Thank you for your experience, your patience and everything you've built and shared along the way.` }),
    (n, y) => ({ short: `Celebrating ${y} remarkable years, ${n}.`, special: `Happy work anniversary, ${n}. ${y} years is a lasting legacy, and so many of us have learned from you. Thank you for your dedication.` })
  ],
  STEADY: [
    (n, y) => ({ short: `Happy ${y}-year work anniversary, ${n}!`, special: `Happy work anniversary, ${n}! ${y} years of great work and good company. Thank you for everything you do, and here's to the next chapter.` }),
    (n, y) => ({ short: `${y} years with the team. Congratulations, ${n}!`, special: `Congratulations on ${y} years, ${n}! Your steady contribution makes a real difference, and we're glad to celebrate it with you today.` })
  ]
};

/** A hand-written note, picked at random (`random` is injectable for tests). */
export function templateCopy(kind: CelebrationKind, firstName: string, years?: number, random: () => number = Math.random): CelebrationCopy {
  const y = Math.max(1, years ?? 1);
  const pool = kind === "BIRTHDAY" ? BIRTHDAY : ANNIVERSARY[anniversaryTone(y)];
  const pick = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  return pick(firstName, y);
}

/** Every template, for the test that holds them to the same rules as the model. */
export function allTemplateCopies(firstName: string): Array<{ kind: CelebrationKind; years?: number; copy: CelebrationCopy }> {
  const out: Array<{ kind: CelebrationKind; years?: number; copy: CelebrationCopy }> = BIRTHDAY.map((t) => ({ kind: "BIRTHDAY" as const, copy: t(firstName, 0) }));
  const sample: Record<AnniversaryTone, number> = { WELCOME: 1, MILESTONE: 5, LEGACY: 12, STEADY: 3 };
  for (const tone of Object.keys(ANNIVERSARY) as AnniversaryTone[]) {
    for (const t of ANNIVERSARY[tone]) out.push({ kind: "ANNIVERSARY", years: sample[tone], copy: t(firstName, sample[tone]) });
  }
  return out;
}
