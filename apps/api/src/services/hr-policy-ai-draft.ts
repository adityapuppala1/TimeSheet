/**
 * WHAT: the pure half of "Draft from a document (AI)" (hr-policy-ai-draft.service.ts): splitting a long
 * document into readings, sanitising what the model returns, checking each value's source sentence
 * against the document, checking holiday dates against their sentence, merging readings, and building
 * the policy draft in data-transfer.service.ts#exportPolicy's shape.
 *
 * THE MODEL'S OUTPUT IS UNTRUSTED INPUT. Nothing it returns reaches the draft without passing through
 * sanitiseAiOutput first: only the keys listed in hr-policy-ai-draft-prompt.ts are read (anything else
 * is dropped), every value is coerced and checked with the SAME zod field schemas the policy import
 * uses (leaveTypeBody, attendanceSettingsBody, leaveSettingsBody, calendarBody), numbers are clamped to
 * those schemas' ranges, strings are cut to their lengths and lists are capped.
 *
 * NEVER INVENT: a value with no source sentence, or a sentence that is not in the document, is kept
 * but reported as not confirmed. A holiday is kept only when its sentence is in the document AND
 * states that day and month; otherwise it moves to "Not found" as "<name>: date not stated".
 *
 * Paths name things by identity, never by position, so readings of different parts merge cleanly:
 *   leaveTypes[CL]                       (the type itself)    leaveTypes[CL].annualQuota
 *   holidayCalendars[Holidays 2026]      (the calendar)       holidayCalendars[Holidays 2026].maxOptionalPerYear
 *   holidayCalendars[Holidays 2026].holidays[2026-01-26]
 *   attendanceSettings.expectedStartMinute                    leaveSettings.leaveYearStartMonth
 */
import { z } from "zod";
import { attendanceSettingsBody, calendarBody } from "./attendance-settings.service.js";
import { leaveSettingsBody, leaveTypeBody } from "./leave.service.js";
import { isRealIsoDate } from "./user-csv.service.js";
import {
  DRAFT_ATTENDANCE_FIELDS,
  DRAFT_LEAVE_SETTINGS_FIELDS,
  DRAFT_LEAVE_TYPE_FIELDS,
  POLICY_DRAFT_CHUNK_CHARS
} from "./hr-policy-ai-draft-prompt.js";

export const DRAFT_CAPS = {
  leaveTypes: 50,
  calendars: 20,
  holidaysPerCalendar: 200,
  sources: 1000,
  notFound: 100,
  quoteChars: 600,
  noteChars: 200,
  pathChars: 200
} as const;

/**
 * A source sentence shorter than this (normalised, ellipses left out) proves nothing: "12 days"
 * occurs in any policy. Each piece between ellipses must also be this long on its own, so a quote
 * cannot be stitched together from fragments ("12 ... days ... casual").
 */
const MIN_QUOTE_CHARS = 20;
const MIN_QUOTE_PIECE_CHARS = 12;
/** A holiday's quote is short by nature ("Holi: 14/03/2026") and must also state its date, so it keeps the old floor. */
const MIN_HOLIDAY_QUOTE_CHARS = 8;

/** Bidi overrides and zero-width characters: invisible, and able to make a quote look like something else. */
const INVISIBLE_CHARS = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/* ------------------------------------------------------------------ *
 * Splitting a long document
 * ------------------------------------------------------------------ */

/** Packs pieces into chunks of at most `limit` characters, joined by `glue`. */
function pack(pieces: string[], limit: number, glue: string): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (!current) current = piece;
    else if (current.length + glue.length + piece.length <= limit) current += glue + piece;
    else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** A paragraph longer than one reading: split on lines, and a line longer than that by length. */
function splitLong(paragraph: string, limit: number): string[] {
  const lines: string[] = [];
  for (const line of paragraph.split("\n")) {
    for (let i = 0; i < line.length; i += limit) lines.push(line.slice(i, i + limit));
  }
  return pack(lines, limit, "\n");
}

/**
 * One reading when the text fits; otherwise chunks of at most `limit` characters cut on paragraph
 * boundaries (blank lines), so a rule and its numbers stay in one reading wherever the document allows.
 */
export function splitIntoChunks(text: string, limit: number = POLICY_DRAFT_CHUNK_CHARS): string[] {
  if (text.length <= limit) return [text];
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n[ \t]*\n/)) {
    if (!paragraph.trim()) continue;
    if (paragraph.length <= limit) pieces.push(paragraph);
    else pieces.push(...splitLong(paragraph, limit));
  }
  return pack(pieces, limit, "\n\n");
}

/* ------------------------------------------------------------------ *
 * Quotes and dates
 * ------------------------------------------------------------------ */

/** Case, curly quotes, dashes, ligatures and runs of whitespace (PDF line breaks) stop mattering. */
export function normaliseForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(INVISIBLE_CHARS, "")
    .toLowerCase()
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

const EDGE_CHARS = new Set([" ", '"', "'", ".", ",", ";", ":", "-", "*", "•", "·"]);

/** Strips the punctuation a model adds or drops at a quote's ends (a trailing full stop, quotation marks). */
function trimEdges(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && EDGE_CHARS.has(s[start])) start++;
  while (end > start && EDGE_CHARS.has(s[end - 1])) end--;
  return s.slice(start, end);
}

/**
 * True when the quote occurs in the (already normalised) document. An ellipsis in the quote ("Casual
 * leave (CL) ... 12 days of casual leave") is honoured: each part must occur, in order, and be at
 * least MIN_QUOTE_PIECE_CHARS long. `minChars` is the floor for the whole quote (holidays pass a lower one).
 */
export function quoteOccursIn(quote: string, normalisedText: string, minChars: number = MIN_QUOTE_CHARS): boolean {
  const parts = normaliseForMatch(quote)
    .split(/\.\.\.|…/)
    .map(trimEdges)
    .filter(Boolean);
  if (!parts.length || parts.join(" ").length < minChars) return false;
  if (parts.length > 1 && parts.some((p) => p.length < MIN_QUOTE_PIECE_CHARS)) return false;
  let from = 0;
  for (const part of parts) {
    const at = normalisedText.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return true;
}

const MONTH_NAMES: readonly (readonly string[])[] = [
  ["january", "jan"],
  ["february", "feb"],
  ["march", "mar"],
  ["april", "apr"],
  ["may"],
  ["june", "jun"],
  ["july", "jul"],
  ["august", "aug"],
  ["september", "sept", "sep"],
  ["october", "oct"],
  ["november", "nov"],
  ["december", "dec"]
];

const yearMatches = (written: string | undefined, year: number): boolean => {
  if (!written) return true;
  return written.length === 2 ? Number(written) === year % 100 : Number(written) === year;
};

/**
 * True when the sentence states this date's day and month in a common written form: "1 January",
 * "1st Jan", "1st of January", "Jan 1", "January 1st", "1-Jan-2026", "01/01/2026" (day/month or
 * month/day), "1/1", "2026-01-01". A year, when one is written next to a numeric date, must match.
 */
export function quoteStatesDate(quote: string, isoDate: string): boolean {
  if (!isRealIsoDate(isoDate)) return false;
  const [year, month, dayOfMonth] = isoDate.split("-").map(Number);
  const q = normaliseForMatch(quote);
  if (q.includes(isoDate)) return true;

  const mon = `(?:${MONTH_NAMES[month - 1].join("|")})`;
  const dd = `0?${dayOfMonth}(?:st|nd|rd|th)?`;
  const dayFirst = new RegExp(`(?<!\\d)${dd}(?: of)?[ .,/-]*${mon}(?![a-z])`);
  const monthFirst = new RegExp(`(?<![a-z])${mon}[ .,/-]*${dd}(?!\\d)`);
  return dayFirst.test(q) || monthFirst.test(q) || numericDateMatches(q, year, month, dayOfMonth);
}

/** Numeric: d/m/y, m/d/y, y-m-d. A dot or dash form needs its year ("1.5" is a number, not a date). */
function numericDateMatches(q: string, year: number, month: number, dayOfMonth: number): boolean {
  for (const m of q.matchAll(/(?<!\d)(\d{1,4})([/.-])(\d{1,2})(?:\2(\d{2,4}))?(?!\d)/g)) {
    const [, a, sep, b, c] = m;
    if (a.length === 4) {
      if (c && Number(a) === year && Number(b) === month && Number(c) === dayOfMonth) return true;
      continue;
    }
    if (a.length > 2 || (!c && sep !== "/") || !yearMatches(c, year)) continue;
    const x = Number(a);
    const y = Number(b);
    if ((x === dayOfMonth && y === month) || (x === month && y === dayOfMonth)) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * Field coercion against the import schemas
 * ------------------------------------------------------------------ */

type Outcome = { value: unknown; note?: string } | { error: string } | null;

function unwrap(schema: z.ZodType): z.ZodType {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodNullable) s = s.unwrap() as z.ZodType;
  return s;
}

/** Strips control characters, bidi overrides and zero-width characters, and cuts to `max`. */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  let printable = "";
  for (const ch of raw.replace(INVISIBLE_CHARS, "")) {
    const code = ch.charCodeAt(0);
    printable += code < 32 || code === 127 ? " " : ch;
  }
  return printable.replace(/\s+/g, " ").trim().slice(0, max);
}

/** A list of model-supplied tokens for a warning, cut to a readable length. */
const LIST_TEXT_CHARS = 200;
function listText(values: readonly string[]): string {
  const joined = values.join(", ");
  return joined.length > LIST_TEXT_CHARS ? `${joined.slice(0, LIST_TEXT_CHARS - 1)}…` : joined;
}

function toNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" && /^-?\d{1,9}(?:\.\d{1,6})?$/.test(raw.trim())) return Number(raw.trim());
  return null;
}

function toBoolean(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const t = raw.trim().toLowerCase();
    if (t === "true" || t === "yes") return true;
    if (t === "false" || t === "no") return false;
  }
  return null;
}

const enumToken = (raw: string) => raw.trim().toUpperCase().replace(/[\s-]+/g, "_");

/** "9:30", "09:30 AM", "9.30 pm", "9 am" → minutes after midnight. */
function timeToMinutes(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(raw.trim());
  if (!m) return raw;
  let hours = Number(m[1]);
  const minutes = m[2] ? Number(m[2]) : 0;
  const half = m[3]?.toLowerCase().replace(/\./g, "");
  if (half === "pm" && hours < 12) hours += 12;
  if (half === "am" && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

/** "April" or "Apr" → 4. */
function monthToNumber(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const t = raw.trim().toLowerCase().replace(/\.$/, "");
  const i = MONTH_NAMES.findIndex((names) => names.includes(t));
  return i === -1 ? raw : i + 1;
}

const PRE_COERCE: Record<string, (raw: unknown) => unknown> = {
  expectedStartMinute: timeToMinutes,
  leaveYearStartMonth: monthToNumber
};

/** Rounds to the field's step: whole numbers for an int, half days for the two half-day fields. */
function stepped(key: string, n: number, isInt: boolean): number {
  if (isInt) return Math.round(n);
  if (key === "exitEncashmentMaxDays" || key === "lateMarkDeductionDays") return Math.round(n * 2) / 2;
  return Math.round(n * 100) / 100;
}

function coerceNumber(key: string, base: z.ZodNumber, raw: unknown): Outcome {
  const n = toNumber(raw);
  if (n === null) return { error: "not a number" };
  let v = stepped(key, n, base.isInt);
  let note: string | undefined;
  const min = base.minValue;
  const max = base.maxValue;
  if (min != null && Number.isFinite(min) && v < min) {
    note = `${n} is below the lowest allowed (${min}); used ${min}.`;
    v = min;
  } else if (max != null && Number.isFinite(max) && v > max) {
    note = `${n} is above the highest allowed (${max}); used ${max}.`;
    v = max;
  }
  return { value: v, note };
}

function coerceArray(base: z.ZodArray<z.ZodType>, raw: unknown): Outcome {
  if (!Array.isArray(raw)) return { error: "not a list" };
  const element = unwrap(base.element as z.ZodType);
  const options = element instanceof z.ZodEnum ? (element.options as string[]) : null;
  const values = [...new Set(raw.filter((v): v is string => typeof v === "string").map((v) => enumToken(cleanText(v, 40))).filter(Boolean))];
  const kept = options ? values.filter((v) => options.includes(v)) : values;
  if (!kept.length) return values.length ? { error: `none of ${listText(values)} is allowed` } : null;
  const dropped = values.filter((v) => !kept.includes(v));
  return { value: kept, note: dropped.length ? `left out ${listText(dropped)} (not allowed).` : undefined };
}

/** The value in the schema's base type, before the schema itself checks it. */
function coerceToType(base: z.ZodType, key: string, pre: unknown): Outcome {
  if (base instanceof z.ZodNumber) return coerceNumber(key, base, pre);
  if (base instanceof z.ZodBoolean) {
    const b = toBoolean(pre);
    return b === null ? { error: "not true or false" } : { value: b };
  }
  if (base instanceof z.ZodEnum) return typeof pre === "string" ? { value: enumToken(pre) } : { error: "not one of the allowed values" };
  if (base instanceof z.ZodArray) return coerceArray(base as z.ZodArray<z.ZodType>, pre);
  if (base instanceof z.ZodString) return { value: cleanText(pre, base.maxLength ?? DRAFT_CAPS.noteChars) };
  if (base instanceof z.ZodUnion) {
    const n = toNumber(pre);
    return n === null ? { value: pre } : { value: stepped(key, n, false) };
  }
  return { value: pre };
}

/**
 * One field: null/undefined means "not stated" (no warning). Otherwise the value is coerced to the
 * field schema's type (numbers clamped to its range), then validated with that schema itself.
 */
export function coerceField(schema: z.ZodType, key: string, raw: unknown): Outcome {
  const pre = PRE_COERCE[key] ? PRE_COERCE[key](raw) : raw;
  if (pre === null || pre === undefined || (typeof pre === "string" && !pre.trim())) return null;
  const candidate = coerceToType(unwrap(schema), key, pre);
  if (!candidate || "error" in candidate) return candidate;
  const parsed = schema.safeParse(candidate.value);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "not allowed" };
  return { value: parsed.data, note: candidate.note };
}

/* ------------------------------------------------------------------ *
 * Paths
 * ------------------------------------------------------------------ */

const fieldSuffix = (field?: string) => (field ? "." + field : "");
export const typePath = (code: string, field?: string) => `leaveTypes[${code}]${fieldSuffix(field)}`;
export const calendarPath = (name: string, field?: string) => `holidayCalendars[${name}]${fieldSuffix(field)}`;
export const holidayPath = (calendar: string, date: string) => `holidayCalendars[${calendar}].holidays[${date}]`;

export type ParsedPath =
  | { kind: "type"; code: string; field?: string }
  | { kind: "calendar"; name: string; field?: string }
  | { kind: "holiday"; calendar: string; date: string }
  | { kind: "setting"; section: "attendanceSettings" | "leaveSettings"; key: string };

/** Parses a path this module wrote (canonical form). */
export function parsePath(path: string): ParsedPath | null {
  let m = /^leaveTypes\[([^\]]+)\](?:\.(\w+))?$/.exec(path);
  if (m) return { kind: "type", code: m[1], field: m[2] };
  m = /^holidayCalendars\[([^\]]+)\]\.holidays\[([^\]]+)\]$/.exec(path);
  if (m) return { kind: "holiday", calendar: m[1], date: m[2] };
  m = /^holidayCalendars\[([^\]]+)\](?:\.(\w+))?$/.exec(path);
  if (m) return { kind: "calendar", name: m[1], field: m[2] };
  m = /^(attendanceSettings|leaveSettings)\.(\w+)$/.exec(path);
  if (m) return { kind: "setting", section: m[1] as "attendanceSettings" | "leaveSettings", key: m[2] };
  return null;
}

/** "Casual Leave" → "CL"; "cl" → "CL"; "Earned-leave" → "EARNED_LEAVE". Null when nothing usable is left. */
export function normaliseCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^A-Z0-9_]/g, "")
    .slice(0, 20);
  return /^[A-Z][A-Z0-9_]{0,19}$/.test(code) ? code : null;
}

function initialsOf(name: string): string | null {
  const letters = name
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z]/g, "")[0] ?? "")
    .join("");
  return normaliseCode(letters);
}

/** Calendar names are identities inside brackets: no brackets, compared without case or spaces. */
const calendarKey = (name: string) => name.toLowerCase().replace(/\s+/g, "");

/* ------------------------------------------------------------------ *
 * Sanitising one reading
 * ------------------------------------------------------------------ */

export interface HolidayValue {
  name: string;
  isOptional: boolean;
}

export interface SanitisedReading {
  /** Canonical path → value, in the order the model gave them. Entity paths hold the identity. */
  values: Map<string, unknown>;
  /** Canonical path → the model's quote (the first one given for that path). */
  sources: Map<string, string>;
  /** What the model said the document does not state. */
  notFound: string[];
  /** Holidays dropped for having no real date (before any quote check). */
  datesNotStated: string[];
  warnings: string[];
}

interface Index {
  types: (string | null)[];
  typeByName: Map<string, string>;
  calendars: (string | null)[];
  calendarByKey: Map<string, string>;
  holidays: Map<string, (string | null)[]>;
  holidayByName: Map<string, Map<string, string>>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function listOf(value: unknown, label: string, warnings: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  if (value != null) warnings.push(`${label} was not a list; it was ignored.`);
  return [];
}

function fieldSchemas() {
  // Read on call, not at module load: these services sit in an import cycle with ai.service.ts.
  return {
    leaveType: leaveTypeBody.shape as Record<string, z.ZodType>,
    attendance: attendanceSettingsBody.shape as Record<string, z.ZodType>,
    leave: leaveSettingsBody.shape as Record<string, z.ZodType>,
    maxOptional: calendarBody.shape.maxOptionalPerYear as z.ZodType
  };
}

function setField(out: SanitisedReading, schema: z.ZodType | undefined, path: string, key: string, raw: unknown) {
  if (!schema) return;
  const outcome = coerceField(schema, key, raw);
  if (!outcome) return;
  if ("error" in outcome) {
    out.warnings.push(`${path}: ${outcome.error}; left out.`);
    return;
  }
  out.values.set(path, outcome.value);
  if (outcome.note) out.warnings.push(`${path}: ${outcome.note}`);
}

/** The type's code (written, else the initials of its name), or null with the reason as a warning. */
function leaveTypeCode(item: Record<string, unknown>, name: string, i: number, out: SanitisedReading): string | null {
  const code = normaliseCode(item.code) ?? initialsOf(name);
  if (!code) {
    out.warnings.push(`Leave type ${i + 1} has no usable code or name; it was left out.`);
    return null;
  }
  if (out.values.has(typePath(code))) {
    out.warnings.push(`${typePath(code)} appeared twice in one reading; the second was left out.`);
    return null;
  }
  const written = typeof item.code === "string" ? item.code.trim().toUpperCase() : "";
  if (!written) out.warnings.push(`Leave type "${name}" had no code; it is drafted as ${code}.`);
  else if (written !== code) out.warnings.push(`Leave type code "${cleanText(item.code, 30)}" is drafted as ${code}.`);
  return code;
}

function readLeaveTypes(list: unknown[], out: SanitisedReading, index: Index) {
  const schemas = fieldSchemas().leaveType;
  let kept = 0;
  for (const [i, item] of list.entries()) {
    index.types.push(null);
    if (kept >= DRAFT_CAPS.leaveTypes) {
      out.warnings.push(`Only the first ${DRAFT_CAPS.leaveTypes} leave types were kept.`);
      break;
    }
    if (!isObject(item)) {
      out.warnings.push(`Leave type ${i + 1} was not an object; it was left out.`);
      continue;
    }
    const name = cleanText(item.name, 80);
    const code = leaveTypeCode(item, name, i, out);
    if (!code) continue;
    index.types[index.types.length - 1] = code;
    if (name) index.typeByName.set(name.toLowerCase(), code);
    kept++;
    out.values.set(typePath(code), code);
    for (const f of DRAFT_LEAVE_TYPE_FIELDS) setField(out, schemas[f.key], typePath(code, f.key), f.key, item[f.key]);
  }
}

function readHolidays(list: unknown[], calendar: string, out: SanitisedReading, index: Index) {
  const positions = index.holidays.get(calendar) ?? [];
  const byName = index.holidayByName.get(calendar) ?? new Map<string, string>();
  index.holidays.set(calendar, positions);
  index.holidayByName.set(calendar, byName);
  let kept = [...out.values.keys()].filter((p) => p.startsWith(`${calendarPath(calendar)}.holidays[`)).length;
  for (const [i, h] of list.entries()) {
    positions.push(null);
    if (kept >= DRAFT_CAPS.holidaysPerCalendar) {
      out.warnings.push(`Only the first ${DRAFT_CAPS.holidaysPerCalendar} holidays of ${calendar} were kept.`);
      break;
    }
    if (!isObject(h)) {
      out.warnings.push(`Holiday ${i + 1} of ${calendar} was not an object; it was left out.`);
      continue;
    }
    const name = cleanText(h.name, 120);
    if (!name) {
      out.warnings.push(`Holiday ${i + 1} of ${calendar} has no name; it was left out.`);
      continue;
    }
    const date = typeof h.date === "string" ? h.date.trim() : "";
    if (!isRealIsoDate(date)) {
      out.datesNotStated.push(`${name}: date not stated`);
      continue;
    }
    const path = holidayPath(calendar, date);
    if (out.values.has(path)) {
      out.warnings.push(`${path} appeared twice; the second (${name}) was left out.`);
      continue;
    }
    positions[positions.length - 1] = date;
    byName.set(name.toLowerCase(), date);
    kept++;
    const value: HolidayValue = { name, isOptional: toBoolean(h.isOptional) ?? false };
    out.values.set(path, value);
  }
}

function readCalendars(list: unknown[], out: SanitisedReading, index: Index) {
  const maxOptional = fieldSchemas().maxOptional;
  for (const [i, item] of list.entries()) {
    index.calendars.push(null);
    if (!isObject(item)) {
      out.warnings.push(`Holiday calendar ${i + 1} was not an object; it was left out.`);
      continue;
    }
    const written = cleanText(item.name, 120).replace(/[[\]]/g, "").trim();
    const name = index.calendarByKey.get(calendarKey(written)) ?? (written || "Holidays");
    if (!index.calendarByKey.has(calendarKey(name))) {
      if (index.calendarByKey.size >= DRAFT_CAPS.calendars) {
        out.warnings.push(`Only the first ${DRAFT_CAPS.calendars} holiday calendars were kept.`);
        break;
      }
      index.calendarByKey.set(calendarKey(name), name);
      out.values.set(calendarPath(name), name);
    }
    index.calendars[index.calendars.length - 1] = name;
    setField(out, maxOptional, calendarPath(name, "maxOptionalPerYear"), "maxOptionalPerYear", item.maxOptionalPerYear);
    readHolidays(listOf(item.holidays, `${calendarPath(name)}.holidays`, out.warnings), name, out, index);
  }
}

function readSettings(raw: unknown, section: "attendanceSettings" | "leaveSettings", out: SanitisedReading) {
  if (raw == null) return;
  if (!isObject(raw)) {
    out.warnings.push(`${section} was not an object; it was ignored.`);
    return;
  }
  const schemas = section === "attendanceSettings" ? fieldSchemas().attendance : fieldSchemas().leave;
  const fields = section === "attendanceSettings" ? DRAFT_ATTENDANCE_FIELDS : DRAFT_LEAVE_SETTINGS_FIELDS;
  for (const f of fields) setField(out, schemas[f.key], `${section}.${f.key}`, f.key, raw[f.key]);
}

const TYPE_FIELDS = new Set(DRAFT_LEAVE_TYPE_FIELDS.map((f) => f.key));
const SETTING_FIELDS = {
  attendanceSettings: new Set(DRAFT_ATTENDANCE_FIELDS.map((f) => f.key)),
  leaveSettings: new Set(DRAFT_LEAVE_SETTINGS_FIELDS.map((f) => f.key))
};

function resolveType(ref: string, index: Index): string | null {
  if (/^\d+$/.test(ref)) return index.types[Number(ref)] ?? null;
  const code = normaliseCode(ref);
  if (code && index.types.includes(code)) return code;
  return index.typeByName.get(ref.toLowerCase()) ?? null;
}

function resolveCalendar(ref: string, index: Index): string | null {
  if (/^\d+$/.test(ref)) return index.calendars[Number(ref)] ?? null;
  return index.calendarByKey.get(calendarKey(ref)) ?? null;
}

function resolveHoliday(calendar: string, ref: string, index: Index): string | null {
  if (isRealIsoDate(ref)) return ref;
  if (/^\d+$/.test(ref)) return index.holidays.get(calendar)?.[Number(ref)] ?? null;
  return index.holidayByName.get(calendar)?.get(ref.toLowerCase()) ?? null;
}

/**
 * The model's path → this module's canonical path, or null. Accepts what models actually write:
 * a leading "draft.", spaces around brackets, positions instead of codes ("leaveTypes[0]"), a type's
 * name instead of its code, a holiday's name instead of its date.
 */
function canonicalPath(raw: string, index: Index): string | null {
  // Spaces next to a bracket or a dot never matter; spaces inside a name do. Splitting on the
  // delimiters and trimming each piece removes exactly the first kind.
  const p = raw
    .trim()
    .replace(/^draft\./, "")
    .split(/([[\].])/)
    .map((piece) => piece.trim())
    .join("");
  const type = /^leaveTypes\[([^\]]+)\](?:\.(\w+))?$/.exec(p);
  if (type) {
    const code = resolveType(type[1], index);
    return code && (!type[2] || TYPE_FIELDS.has(type[2])) ? typePath(code, type[2]) : null;
  }
  const calendar = /^holidayCalendars\[([^\]]+)\](?:\.holidays\[([^\]]+)\]|\.(\w+))?$/.exec(p);
  if (calendar) return canonicalCalendarPath(calendar[1], calendar[2], calendar[3], index);
  const setting = /^(attendanceSettings|leaveSettings)\.(\w+)$/.exec(p);
  if (setting && SETTING_FIELDS[setting[1] as "attendanceSettings" | "leaveSettings"].has(setting[2])) return `${setting[1]}.${setting[2]}`;
  return null;
}

function canonicalCalendarPath(ref: string, holidayRef: string | undefined, field: string | undefined, index: Index): string | null {
  const calendar = resolveCalendar(ref, index);
  if (!calendar) return null;
  if (holidayRef) {
    const date = resolveHoliday(calendar, holidayRef, index);
    return date ? holidayPath(calendar, date) : null;
  }
  if (field && field !== "maxOptionalPerYear") return null;
  return calendarPath(calendar, field);
}

/**
 * The FIRST thing done with a model answer. Unknown keys are never read, every field goes through
 * the import schemas, lists are capped; what cannot be used becomes a warning.
 */
export function sanitiseAiOutput(raw: unknown): SanitisedReading {
  const out: SanitisedReading = { values: new Map(), sources: new Map(), notFound: [], datesNotStated: [], warnings: [] };
  const top = z
    .object({
      draft: z.record(z.string(), z.unknown()).catch({}),
      sources: z.array(z.unknown()).catch([]),
      notFound: z.array(z.unknown()).catch([])
    })
    .catch({ draft: {}, sources: [], notFound: [] })
    .parse(raw);
  const index: Index = {
    types: [],
    typeByName: new Map(),
    calendars: [],
    calendarByKey: new Map(),
    holidays: new Map(),
    holidayByName: new Map()
  };

  readLeaveTypes(listOf(top.draft.leaveTypes, "leaveTypes", out.warnings), out, index);
  readCalendars(listOf(top.draft.holidayCalendars, "holidayCalendars", out.warnings), out, index);
  readSettings(top.draft.attendanceSettings, "attendanceSettings", out);
  readSettings(top.draft.leaveSettings, "leaveSettings", out);

  let unmatched = 0;
  for (const s of top.sources.slice(0, DRAFT_CAPS.sources)) {
    if (!isObject(s) || typeof s.path !== "string" || typeof s.quote !== "string") continue;
    const path = canonicalPath(s.path.slice(0, DRAFT_CAPS.pathChars), index);
    const quote = cleanText(s.quote, DRAFT_CAPS.quoteChars);
    if (!path || !quote) {
      unmatched++;
      continue;
    }
    if (!out.sources.has(path)) out.sources.set(path, quote);
  }
  if (top.sources.length > DRAFT_CAPS.sources) out.warnings.push(`Only the first ${DRAFT_CAPS.sources} source sentences were read.`);
  if (unmatched) out.warnings.push(`${unmatched} source sentence(s) did not name a value in the draft and were ignored.`);

  const seen = new Set<string>();
  for (const n of top.notFound) {
    const text = cleanText(n, DRAFT_CAPS.noteChars);
    if (!text || seen.has(text.toLowerCase())) continue;
    if (seen.size >= DRAFT_CAPS.notFound) break;
    seen.add(text.toLowerCase());
    out.notFound.push(text);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Verifying one reading against the document
 * ------------------------------------------------------------------ */

/**
 * How far a value's sentence backs it:
 *   confirmed    the sentence is in the document AND states the value itself (the number, the time,
 *                the month, the name, the holiday's date);
 *   inferred     the sentence is in the document but the value is a reading of it: a yes/no rule, a
 *                choice from a list, a number the sentence does not write, or a field that borrows
 *                its leave type's general sentence;
 *   unconfirmed  no sentence, or one that is not in the document.
 */
export type SourceStatus = "confirmed" | "inferred" | "unconfirmed";

export interface DraftEntry {
  value: unknown;
  quote: string | null;
  status: SourceStatus;
  /** status === "confirmed" (kept for clients that read the boolean). */
  confirmed: boolean;
}

export interface VerifiedReading {
  entries: Map<string, DraftEntry>;
  notFound: string[];
  datesNotStated: string[];
  warnings: string[];
}

const entityOf = (parsed: ParsedPath): string | null => {
  if (parsed.kind === "type" && parsed.field) return typePath(parsed.code);
  if (parsed.kind === "calendar" && parsed.field) return calendarPath(parsed.name);
  return null;
};

const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "twenty-one", "twenty-two", "twenty-three", "twenty-four", "twenty-five", "twenty-six", "twenty-seven", "twenty-eight", "twenty-nine", "thirty",
  "thirty-one"
];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when the (normalised) quote writes this number: as digits on their own ("12", "12.0", not
 * "112", "1.25", "12.5" or part of a date; a full stop after it is fine), as an English word up to
 * thirty-one, or as "half" for 0.5.
 */
export function quoteStatesNumber(q: string, n: number): boolean {
  if (!Number.isFinite(n) || n < 0) return false;
  const [whole, fraction] = String(n).split(".");
  const digits = fraction ? `0*${whole}\\.${fraction}0*` : `0*${whole}(?:\\.0+)?`;
  // Not part of a longer number, a decimal or a date ("2026-04-01" does not state 4).
  if (new RegExp(String.raw`(?<!\d)(?<!\d[.\-/])${digits}(?![.\-/]?\d)`).test(q)) return true;
  if (n === 0.5 && /(?<![a-z])half(?![a-z])/.test(q)) return true;
  if (!Number.isInteger(n) || n >= NUMBER_WORDS.length) return false;
  const word = NUMBER_WORDS[n].replace("-", "[- ]");
  return new RegExp(`(?<![a-z-])${word}(?![a-z-])`).test(q);
}

// H:MM / H.MM with an optional am/pm, or H am/pm. Built from named parts, each simple to read.
const CLOCK_HOUR = String.raw`(?<![\d.:])(\d{1,2})`;
const CLOCK_MINUTES = String.raw`(?:[:.](\d{2}))?`;
const CLOCK_MERIDIEM = String.raw`\s*(a\.?m\.?|p\.?m\.?)?(?![a-z\d])`;
const CLOCK_TIME = new RegExp(CLOCK_HOUR + CLOCK_MINUTES + CLOCK_MERIDIEM, "g");

/** The minutes after midnight a clock match writes, or null when it is not a time ("9" alone, 13 pm, 9:75). */
function clockMinutes(hh: string, mm: string | undefined, half: string | undefined): number | null {
  if (mm === undefined && half === undefined) return null;
  const min = mm === undefined ? 0 : Number(mm);
  if (min > 59) return null;
  let h = Number(hh);
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half.startsWith("p") ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + min;
}

/** True when the (normalised) quote writes this time of day: 09:30, 9:30, 9.30 am, 9:30am, 2 pm, 14:00, 0930 hrs. */
export function quoteStatesTime(q: string, minutes: number): boolean {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 24 * 60) return false;
  // A bare number ("9") is not a time.
  for (const m of q.matchAll(CLOCK_TIME)) {
    if (clockMinutes(m[1], m[2], m[3]) === minutes) return true;
  }
  // 0930 hrs
  for (const m of q.matchAll(/(?<!\d)([01]\d|2[0-3])([0-5]\d)\s*(?:hrs|hours|h)(?![a-z])/g)) {
    if (Number(m[1]) * 60 + Number(m[2]) === minutes) return true;
  }
  return false;
}

/** "May" is also a verb: it counts only next to a day ("1 May", "May 1") or after "in", "from" or "of". */
const MAY_AS_MONTH = [/\d(?:st|nd|rd|th)?(?: of)? may(?![a-z])/, /(?<![a-z])may \d/, /(?<![a-z])(?:in|from|of) may(?![a-z])/];

/** True when the (normalised) quote names this month. */
export function quoteStatesMonth(q: string, month: number): boolean {
  const names = MONTH_NAMES[month - 1];
  if (!names) return false;
  if (month === 5) return MAY_AS_MONTH.some((re) => re.test(q));
  return new RegExp(`(?<![a-z])(?:${names.join("|")})(?![a-z])`).test(q);
}

/** True when the (normalised) quote contains this text value (a leave type's name). */
function quoteStatesText(q: string, value: string): boolean {
  const v = normaliseForMatch(value);
  return v.length > 0 && new RegExp(`(?<![a-z0-9])${escapeRegex(v)}(?![a-z0-9])`).test(q);
}

/**
 * Does this field's own quote write its value? Numbers, the start time, the leave year's month and a
 * type's name can be checked; yes/no rules, choices from a list and lists of choices cannot, so they
 * are "inferred" at best.
 */
function valueStated(parsed: ParsedPath, value: unknown, quote: string): boolean {
  if (parsed.kind === "holiday") return false;
  const key = parsed.kind === "setting" ? parsed.key : parsed.field;
  if (!key) return false;
  const q = normaliseForMatch(quote);
  if (key === "expectedStartMinute") return typeof value === "number" && quoteStatesTime(q, value);
  if (key === "leaveYearStartMonth") return typeof value === "number" && quoteStatesMonth(q, value);
  if (typeof value === "number") return quoteStatesNumber(q, value);
  if (key === "name" && typeof value === "string") return quoteStatesText(q, value);
  return false;
}

const withStatus = (value: unknown, quote: string | null, status: SourceStatus): DraftEntry => ({ value, quote, status, confirmed: status === "confirmed" });

function verifyHoliday(out: VerifiedReading, reading: SanitisedReading, path: string, date: string, value: HolidayValue, normalisedText: string) {
  const quote = reading.sources.get(path) ?? null;
  const ok = quote !== null && quoteOccursIn(quote, normalisedText, MIN_HOLIDAY_QUOTE_CHARS) && quoteStatesDate(quote, date);
  if (ok) out.entries.set(path, withStatus(value, quote, "confirmed"));
  else out.datesNotStated.push(`${value.name}: date not stated`);
}

function verifyField(out: VerifiedReading, reading: SanitisedReading, path: string, parsed: ParsedPath, value: unknown, normalisedText: string) {
  const own = reading.sources.get(path) ?? null;
  const entity = entityOf(parsed);
  const quote = own ?? (entity ? reading.sources.get(entity) : undefined) ?? null;
  let status: SourceStatus = "unconfirmed";
  if (quote !== null && quoteOccursIn(quote, normalisedText)) {
    // An entity marker (the type or calendar itself) is backed by any real sentence naming it.
    const isMarker = (parsed.kind === "type" || parsed.kind === "calendar") && !parsed.field;
    status = isMarker || (own !== null && valueStated(parsed, value, own)) ? "confirmed" : "inferred";
  }
  out.entries.set(path, withStatus(value, quote, status));
}

/**
 * Every value gets its quote (its own, else its leave type's or calendar's) and a status (see
 * SourceStatus). A value can only be "confirmed" by its OWN quote: one that borrows its leave type's
 * sentence is "inferred" at best. A holiday stays only when its OWN quote occurs in the document and
 * states its day and month; any other holiday becomes "<name>: date not stated".
 */
export function verifyReading(reading: SanitisedReading, normalisedText: string): VerifiedReading {
  const out: VerifiedReading = {
    entries: new Map(),
    notFound: [...reading.notFound],
    datesNotStated: [...reading.datesNotStated],
    warnings: [...reading.warnings]
  };
  for (const [path, value] of reading.values) {
    const parsed = parsePath(path);
    if (!parsed) continue;
    if (parsed.kind === "holiday") verifyHoliday(out, reading, path, parsed.date, value as HolidayValue, normalisedText);
    else verifyField(out, reading, path, parsed, value, normalisedText);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Merging readings and building the draft
 * ------------------------------------------------------------------ */

export interface DraftConflict {
  path: string;
  values: Array<{ value: unknown; quote: string | null }>;
}

/** Two values are the same when they differ only in case or surrounding spaces. */
function sameKey(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v));
}

/**
 * Readings of different parts, in document order. For each path the first CONFIRMED value wins (else
 * the first inferred one, else the first value); any different value another part gave for the same path is a conflict for the
 * admin to settle, with each value's sentence.
 */
export function mergeReadings(readings: readonly VerifiedReading[]): { entries: Map<string, DraftEntry>; conflicts: DraftConflict[] } {
  const candidates = new Map<string, DraftEntry[]>();
  for (const r of readings) {
    for (const [path, entry] of r.entries) {
      const list = candidates.get(path) ?? [];
      list.push(entry);
      candidates.set(path, list);
    }
  }
  const entries = new Map<string, DraftEntry>();
  const conflicts: DraftConflict[] = [];
  for (const [path, list] of candidates) {
    entries.set(path, list.find((c) => c.status === "confirmed") ?? list.find((c) => c.status === "inferred") ?? list[0]);
    const distinct = new Map<string, DraftEntry>();
    for (const c of list) if (!distinct.has(sameKey(c.value))) distinct.set(sameKey(c.value), c);
    if (distinct.size > 1) conflicts.push({ path, values: [...distinct.values()].map((c) => ({ value: c.value, quote: c.quote })) });
  }
  return { entries, conflicts };
}

export interface DraftLeaveType extends Record<string, unknown> {
  code: string;
}

export interface DraftCalendar {
  name: string;
  maxOptionalPerYear?: number | null;
  holidays: Array<{ date: string; name: string; isOptional: boolean }>;
}

/** data-transfer.service.ts#exportPolicy's shape: what preview and apply accept. */
export interface PolicyDraft {
  format: "timesphere-hr-policy";
  version: 1;
  leaveTypes: DraftLeaveType[];
  holidayCalendars: DraftCalendar[];
  attendanceSettings: Record<string, unknown>;
  leaveSettings: Record<string, unknown>;
}

export interface DraftSource {
  path: string;
  quote: string | null;
  status: SourceStatus;
  /** status === "confirmed"; kept for clients that read the boolean. */
  confirmed: boolean;
}

interface Assembly {
  types: Map<string, DraftLeaveType>;
  calendars: Map<string, DraftCalendar>;
  draft: PolicyDraft;
  warnings: Set<string>;
}

function typeFor(a: Assembly, code: string): DraftLeaveType | null {
  const existing = a.types.get(code);
  if (existing) return existing;
  if (a.types.size >= DRAFT_CAPS.leaveTypes) {
    a.warnings.add(`Only the first ${DRAFT_CAPS.leaveTypes} leave types were kept.`);
    return null;
  }
  const t: DraftLeaveType = { code };
  a.types.set(code, t);
  return t;
}

function calendarFor(a: Assembly, name: string): DraftCalendar | null {
  const existing = a.calendars.get(name);
  if (existing) return existing;
  if (a.calendars.size >= DRAFT_CAPS.calendars) {
    a.warnings.add(`Only the first ${DRAFT_CAPS.calendars} holiday calendars were kept.`);
    return null;
  }
  const c: DraftCalendar = { name, holidays: [] };
  a.calendars.set(name, c);
  return c;
}

/** Puts one value in the draft. True when it is a value (not just a type or calendar) and was kept. */
function place(a: Assembly, parsed: ParsedPath, value: unknown): boolean {
  if (parsed.kind === "type") {
    const t = typeFor(a, parsed.code);
    if (!t || !parsed.field) return false;
    t[parsed.field] = value;
    return true;
  }
  if (parsed.kind === "calendar") {
    const c = calendarFor(a, parsed.name);
    if (!c || parsed.field !== "maxOptionalPerYear") return false;
    c.maxOptionalPerYear = value as number | null;
    return true;
  }
  if (parsed.kind === "holiday") {
    const c = calendarFor(a, parsed.calendar);
    if (!c) return false;
    if (c.holidays.length >= DRAFT_CAPS.holidaysPerCalendar) {
      a.warnings.add(`Only the first ${DRAFT_CAPS.holidaysPerCalendar} holidays of ${parsed.calendar} were kept.`);
      return false;
    }
    c.holidays.push({ date: parsed.date, ...(value as HolidayValue) });
    return true;
  }
  a.draft[parsed.section][parsed.key] = value;
  return true;
}

/** The draft plus one source per value in it (entity markers excluded), caps re-applied after merging. */
export function buildDraft(entries: Map<string, DraftEntry>): { draft: PolicyDraft; sources: DraftSource[]; warnings: string[] } {
  const a: Assembly = {
    types: new Map(),
    calendars: new Map(),
    draft: {
      format: "timesphere-hr-policy",
      version: 1,
      leaveTypes: [],
      holidayCalendars: [],
      attendanceSettings: {},
      leaveSettings: {}
    },
    warnings: new Set()
  };
  const sources: DraftSource[] = [];
  for (const [path, entry] of entries) {
    const parsed = parsePath(path);
    if (parsed && place(a, parsed, entry.value)) sources.push({ path, quote: entry.quote, status: entry.status, confirmed: entry.status === "confirmed" });
  }
  a.draft.leaveTypes = [...a.types.values()];
  a.draft.holidayCalendars = [...a.calendars.values()].map((c) => ({ ...c, holidays: [...c.holidays].sort((x, y) => x.date.localeCompare(y.date)) }));
  return { draft: a.draft, sources, warnings: [...a.warnings] };
}

/** What a leave type NEW to this workspace gets for the three keys the model is never asked for. */
export const NEW_TYPE_DEFAULTS = { colour: "primary", enabled: true } as const;
const SORT_STEP = 10;
const SORT_MAX = 10_000; // leaveTypeBody.sortOrder's ceiling

/**
 * The import needs colour, enabled and sortOrder to CREATE a type, and the model never fills them.
 * They are filled here for codes this workspace does not have yet (colour "primary", on, listed after
 * the existing types: highest sortOrder + 10, + 20, ...). A code that already exists gets none of the
 * three: an absent key leaves the stored value alone on apply (data-transfer.service.ts#policyTypes
 * updates only the keys present), so the draft cannot recolour, switch on or reorder a type the
 * workspace already has. Mutates and returns the draft; returns the new codes.
 */
export function fillNewTypeDefaults(draft: PolicyDraft, existing: ReadonlyArray<{ code: string; sortOrder?: number | null }>): string[] {
  const known = new Set(existing.map((t) => t.code));
  let next = existing.reduce((max, t) => Math.max(max, typeof t.sortOrder === "number" ? t.sortOrder : 0), 0);
  const created: string[] = [];
  draft.leaveTypes = draft.leaveTypes.map((t) => {
    const rest: Partial<DraftLeaveType> = { ...t };
    delete rest.colour;
    delete rest.enabled;
    delete rest.sortOrder;
    if (known.has(t.code)) return rest as DraftLeaveType;
    next = Math.min(next + SORT_STEP, SORT_MAX);
    created.push(t.code);
    // requiresDocumentAfterDays is nullable but REQUIRED to create a type; "not stated" means no
    // document rule (null), which the admin sees in the review and can change. Never filled for an
    // existing code, so an apply cannot clear a rule the workspace already has.
    const docRule = rest.requiresDocumentAfterDays === undefined ? { requiresDocumentAfterDays: null } : {};
    return { ...rest, ...NEW_TYPE_DEFAULTS, ...docRule, sortOrder: next } as DraftLeaveType;
  });
  return created;
}

/** A yearly leave type without its allowance or carry forward (a per-event type has neither). */
function missingForType(t: DraftLeaveType): string[] {
  if (t.grantedPerEvent === true) return [];
  const label = typeof t.name === "string" && t.name ? `${t.name} (${t.code})` : t.code;
  const out: string[] = [];
  if (t.annualQuota === undefined) out.push(`${label}: days per year`);
  if (t.carryForwardMax === undefined) out.push(`${label}: carry forward`);
  return out;
}

/**
 * The usual policy items the merged draft does not have. Used for a document read in parts, where
 * each part's own "not found" list only describes that part.
 */
export function missingFromDraft(draft: PolicyDraft): string[] {
  const out: string[] = [];
  if (!draft.leaveTypes.length) out.push("Leave types");
  for (const t of draft.leaveTypes) out.push(...missingForType(t));
  if (!draft.holidayCalendars.some((c) => c.holidays.length)) out.push("Holiday list");
  if (draft.leaveSettings.leaveYearStartMonth === undefined) out.push("Leave year start month");
  if (draft.attendanceSettings.expectedStartMinute === undefined) out.push("Office start time");
  if (draft.attendanceSettings.probationMonths === undefined) out.push("Probation period");
  if (draft.attendanceSettings.wfhEnabled === undefined && draft.attendanceSettings.wfhDaysPerQuarter === undefined) out.push("Work from home");
  return out;
}
