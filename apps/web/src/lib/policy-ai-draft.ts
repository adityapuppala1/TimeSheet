/**
 * WHAT: the pure half of "Draft from a document (AI)" (pages/settings/PolicyAiDraftDialog.tsx): reading the
 * server's source paths, applying a conflict choice, summary
 * counts and immutable edits to the draft. No I/O, nothing here validates against the real schema.
 *
 * WHY: the server's dry run stays the source of truth. This only keeps the admin's edits consistent and says
 * which values to look at twice.
 */
import type { TransferResult } from "../services/attendance-api";
import { settingLabel } from "./policy-preview";

export interface DraftLeaveType extends Record<string, unknown> {
  code: string;
}
export interface DraftHoliday {
  date: string;
  name: string;
  isOptional: boolean;
  /** Client only: stable React key, assigned once when the response arrives. Stripped by outgoingDocument. */
  uid?: string;
  /** Client only: the date the server drafted. Source, flag and conflict lookups are keyed by it, so editing the date cannot break them. */
  origDate?: string;
}
export interface DraftCalendar {
  name: string;
  maxOptionalPerYear?: number | null;
  holidays: DraftHoliday[];
}
export interface PolicyDraft {
  format: string;
  version: number;
  leaveTypes: DraftLeaveType[];
  holidayCalendars: DraftCalendar[];
  attendanceSettings: Record<string, unknown>;
  leaveSettings: Record<string, unknown>;
}
export interface DraftSource {
  path: string;
  quote: string | null;
  /** True only for "confirmed". */
  confirmed: boolean;
  status?: SourceStatus;
}
export type SourceStatus = "confirmed" | "inferred" | "unconfirmed";
export interface DraftConflict {
  path: string;
  values: Array<{ value: unknown; quote: string | null }>;
}
export interface PolicyAiDraftResponse {
  mode: "quick" | "careful";
  draft: PolicyDraft;
  sources: DraftSource[];
  notFound: string[];
  conflicts: DraftConflict[];
  warnings: string[];
  preview: TransferResult;
  chunks: number;
  truncated: boolean;
}

export type ParsedSourcePath =
  | { kind: "type"; code: string; field?: string }
  | { kind: "calendar"; name: string; field?: string }
  | { kind: "holiday"; calendar: string; date: string }
  | { kind: "setting"; section: "attendanceSettings" | "leaveSettings"; key: string };

/** Mirrors the API's parsePath (hr-policy-ai-draft.ts). Null for a path it did not write. */
export function parseSourcePath(path: string): ParsedSourcePath | null {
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

export const typeFieldPath = (code: string, field: string) => `leaveTypes[${code}].${field}`;
export const holidayPath = (calendar: string, date: string) => `holidayCalendars[${calendar}].holidays[${date}]`;
export const settingPath = (section: "attendanceSettings" | "leaveSettings", key: string) => `${section}.${key}`;

export type SourceIndex = ReadonlyMap<string, DraftSource>;

export function indexSources(sources: readonly DraftSource[]): SourceIndex {
  const map = new Map<string, DraftSource>();
  for (const s of sources) if (!map.has(s.path)) map.set(s.path, s);
  return map;
}

/** The source for one leave-type field. */
export const fieldSource = (index: SourceIndex, code: string, field: string) => index.get(typeFieldPath(code, field));

/** Every source that belongs to one leave type, in index order. */
export function typeSources(index: SourceIndex, code: string): DraftSource[] {
  const out: DraftSource[] = [];
  for (const [path, s] of index) {
    const p = parseSourcePath(path);
    if (p?.kind === "type" && p.code === code) out.push(s);
  }
  return out;
}

/** The three-state status; falls back to the boolean for an older response. */
export const sourceStatus = (s: DraftSource): SourceStatus => s.status ?? (s.confirmed ? "confirmed" : "unconfirmed");

export const holidaySource = (index: SourceIndex, calendar: string, date: string) => index.get(holidayPath(calendar, date));
export const settingSource = (index: SourceIndex, section: "attendanceSettings" | "leaveSettings", key: string) => index.get(settingPath(section, key));

/** A value worth a second look: the sentence was not found in the document, or there is none. */
export const isFlagged = (s: DraftSource | undefined) => !s || !s.confirmed;

/** Paths with a conflict, for flagging. */
export const conflictPaths = (conflicts: readonly DraftConflict[]) => new Set(conflicts.map((c) => c.path));

export function typeIsFlagged(index: SourceIndex, conflicts: ReadonlySet<string>, code: string): boolean {
  const own = typeSources(index, code);
  if (own.some((s) => !s.confirmed)) return true;
  for (const p of conflicts) {
    const parsed = parseSourcePath(p);
    if (parsed?.kind === "type" && parsed.code === code) return true;
  }
  return false;
}

export function holidayIsFlagged(index: SourceIndex, conflicts: ReadonlySet<string>, calendar: string, date: string): boolean {
  const path = holidayPath(calendar, date);
  const s = index.get(path);
  return conflicts.has(path) || (s !== undefined && !s.confirmed);
}

/** Flagged items first, otherwise the original order. */
export function flaggedFirst<T>(items: readonly T[], flagged: (item: T) => boolean): T[] {
  const yes: T[] = [];
  const no: T[] = [];
  for (const it of items) (flagged(it) ? yes : no).push(it);
  return [...yes, ...no];
}

/** A conflict's value in words, for the radio label. */
export function conflictValueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "object") {
    const v = value as { name?: unknown; isOptional?: unknown };
    if (typeof v.name === "string") return v.isOptional === true ? `${v.name} (optional)` : v.name;
    return JSON.stringify(value);
  }
  return String(value);
}

const cloneDraft = (d: PolicyDraft): PolicyDraft => ({
  ...d,
  leaveTypes: d.leaveTypes.map((t) => ({ ...t })),
  holidayCalendars: d.holidayCalendars.map((c) => ({ ...c, holidays: c.holidays.map((h) => ({ ...h })) })),
  attendanceSettings: { ...d.attendanceSettings },
  leaveSettings: { ...d.leaveSettings }
});


/** Each writer edits the clone in place and says whether the path was found in the draft. */
function writeTypeField(next: PolicyDraft, parsed: Extract<ParsedSourcePath, { kind: "type" }>, value: unknown): boolean {
  const t = next.leaveTypes.find((x) => x.code === parsed.code);
  if (!t || !parsed.field) return false;
  t[parsed.field] = value;
  return true;
}

function writeCalendarCap(next: PolicyDraft, parsed: Extract<ParsedSourcePath, { kind: "calendar" }>, value: unknown): boolean {
  const c = next.holidayCalendars.find((x) => x.name === parsed.name);
  if (!c) return false;
  c.maxOptionalPerYear = value as number | null;
  return true;
}

function writeHoliday(next: PolicyDraft, parsed: Extract<ParsedSourcePath, { kind: "holiday" }>, value: unknown): boolean {
  const h = next.holidayCalendars.find((x) => x.name === parsed.calendar)?.holidays.find((x) => (x.origDate ?? x.date) === parsed.date);
  const v = value as { name?: unknown; isOptional?: unknown } | null;
  if (!h || !v) return false;
  if (typeof v.name === "string") h.name = v.name;
  if (typeof v.isOptional === "boolean") h.isOptional = v.isOptional;
  return true;
}

function writeConflict(next: PolicyDraft, parsed: ParsedSourcePath, value: unknown): boolean {
  if (parsed.kind === "type" && parsed.field) return writeTypeField(next, parsed, value);
  if (parsed.kind === "calendar" && parsed.field === "maxOptionalPerYear") return writeCalendarCap(next, parsed, value);
  if (parsed.kind === "holiday") return writeHoliday(next, parsed, value);
  if (parsed.kind !== "setting") return false;
  next[parsed.section][parsed.key] = value;
  return true;
}

/** Writes one conflict value into the draft. A path that is not in the draft is left alone. */
export function applyConflictChoice(draft: PolicyDraft, path: string, value: unknown): PolicyDraft {
  const parsed = parseSourcePath(path);
  if (!parsed) return draft;
  const next = cloneDraft(draft);
  return writeConflict(next, parsed, value) ? next : draft;
}

/** Gives every holiday a stable client id and remembers its drafted date. Call once when the response arrives. */
export function withClientIds(draft: PolicyDraft): PolicyDraft {
  return {
    ...draft,
    holidayCalendars: draft.holidayCalendars.map((c, ci) => ({ ...c, holidays: c.holidays.map((h, hi) => ({ ...h, uid: `h${ci}-${hi}`, origDate: h.date })) }))
  };
}

/**
 * The document sent to preview, apply and download: the draft exactly as the server wrote it plus the admin's
 * edits, with the client-only holiday fields removed. Nothing is added: the server leaves colour, enabled and
 * sortOrder off an EXISTING leave type on purpose (an absent key keeps the stored value on apply).
 */
export function outgoingDocument(draft: PolicyDraft): PolicyDraft {
  return {
    ...draft,
    holidayCalendars: draft.holidayCalendars.map((c) => ({
      ...c,
      holidays: c.holidays.map(({ uid: _uid, origDate: _origDate, ...h }) => h)
    }))
  };
}

const TYPE_FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "name",
  annualQuota: "days per year",
  carryForwardMax: "carry forward limit",
  isPaid: "paid",
  accrual: "accrual",
  requiresDocumentAfterDays: "document needed after (days)"
};
const camelWords = (k: string) => k.replace(/([A-Z])/g, " $1").toLowerCase();

/** A path in words: "leaveTypes[CL].annualQuota" becomes "Casual Leave (CL): days per year". */
export function conflictLabel(path: string, draft?: PolicyDraft): string {
  const p = parseSourcePath(path);
  if (!p) return path;
  if (p.kind === "type") {
    const t = draft?.leaveTypes.find((x) => x.code === p.code);
    const base = typeof t?.name === "string" && t.name ? `${t.name} (${p.code})` : p.code;
    return p.field ? `${base}: ${TYPE_FIELD_LABELS[p.field] ?? camelWords(p.field)}` : base;
  }
  if (p.kind === "calendar") return p.field === "maxOptionalPerYear" ? `${p.name}: optional holidays a year` : p.name;
  if (p.kind === "holiday") return `${p.calendar}: holiday on ${p.date}`;
  return settingLabel(p.key);
}

export type DraftSection = "types" | "calendars" | "settings";

/** Which review section a source path belongs to, so an edit can clear that section's tick. */
export function sectionOfPath(path: string): DraftSection | null {
  const p = parseSourcePath(path);
  if (!p) return null;
  if (p.kind === "type") return "types";
  return p.kind === "setting" ? "settings" : "calendars";
}

/** By position, not code: a draft can hold the same code twice. */
export function updateLeaveType(draft: PolicyDraft, index: number, patch: Record<string, unknown>): PolicyDraft {
  return { ...draft, leaveTypes: draft.leaveTypes.map((t, i) => (i === index ? { ...t, ...patch } : t)) };
}

export function removeLeaveType(draft: PolicyDraft, index: number): PolicyDraft {
  return { ...draft, leaveTypes: draft.leaveTypes.filter((_, i) => i !== index) };
}

export function updateHoliday(draft: PolicyDraft, calendar: string, index: number, patch: Partial<DraftHoliday>): PolicyDraft {
  return {
    ...draft,
    holidayCalendars: draft.holidayCalendars.map((c) => (c.name === calendar ? { ...c, holidays: c.holidays.map((h, i) => (i === index ? { ...h, ...patch } : h)) } : c))
  };
}

export function removeHoliday(draft: PolicyDraft, calendar: string, index: number): PolicyDraft {
  return {
    ...draft,
    holidayCalendars: draft.holidayCalendars.map((c) => (c.name === calendar ? { ...c, holidays: c.holidays.filter((_, i) => i !== index) } : c))
  };
}

export interface DraftSummary {
  leaveTypes: number;
  calendars: number;
  holidays: number;
  settings: number;
  notConfirmed: number;
  notFound: number;
  conflicts: number;
}

export function summarise(r: Pick<PolicyAiDraftResponse, "draft" | "sources" | "notFound" | "conflicts">): DraftSummary {
  return {
    leaveTypes: r.draft.leaveTypes.length,
    calendars: r.draft.holidayCalendars.length,
    holidays: r.draft.holidayCalendars.reduce((n, c) => n + c.holidays.length, 0),
    settings: Object.keys(r.draft.attendanceSettings).length + Object.keys(r.draft.leaveSettings).length,
    notConfirmed: r.sources.filter((s) => !s.confirmed).length,
    notFound: r.notFound.length,
    conflicts: r.conflicts.length
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "4 leave types, 1 calendar with 18 holidays, 9 settings · 3 not confirmed · 2 not found · 1 conflict" */
export function summaryLine(s: DraftSummary): string {
  const parts = [plural(s.leaveTypes, "leave type"), `${plural(s.calendars, "calendar")} with ${plural(s.holidays, "holiday")}`, plural(s.settings, "setting")];
  const flags = [s.notConfirmed > 0 ? `${s.notConfirmed} not confirmed` : "", s.notFound > 0 ? `${s.notFound} not found` : "", s.conflicts > 0 ? plural(s.conflicts, "conflict") : ""].filter(Boolean);
  return [parts.join(", "), ...flags].join(" · ");
}

export const DRAFT_ACCEPT = ".pdf,.docx,.txt,.md";
export const DRAFT_MAX_BYTES = 15 * 1024 * 1024;

/** The draft's current value at a source path, or undefined. */
export function valueAtPath(draft: PolicyDraft, path: string): unknown {
  const p = parseSourcePath(path);
  if (!p) return undefined;
  if (p.kind === "type") return p.field ? draft.leaveTypes.find((t) => t.code === p.code)?.[p.field] : undefined;
  if (p.kind === "calendar") return p.field === "maxOptionalPerYear" ? draft.holidayCalendars.find((c) => c.name === p.name)?.maxOptionalPerYear : undefined;
  if (p.kind === "holiday") {
    const h = draft.holidayCalendars.find((c) => c.name === p.calendar)?.holidays.find((x) => (x.origDate ?? x.date) === p.date);
    return h ? { name: h.name, isOptional: h.isOptional } : undefined;
  }
  return draft[p.section][p.key];
}
