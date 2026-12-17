/**
 * WHAT: reads a policy JSON file (Import & export → Policy configuration) in the browser and turns it into
 * rows a person can read: leave types, holiday calendars and settings. Pure; no I/O.
 *
 * WHY: the server's dry run says what would change, but not what the file CONTAINS. This is display only:
 * the server preview stays the source of truth, and nothing here validates against the real schema.
 */
import { FIELD_LABELS, LEAVE_SETTING_LABELS } from "./attendance-settings-model";
import { genderScopeText } from "./employment-type";
import { groupHolidaysByMonth, type HolidayMonth } from "./holiday-groups";

const BOM = new RegExp(`^${String.fromCodePoint(0xfeff)}`);
export const POLICY_FORMAT = "timesphere-hr-policy";

export interface PreviewLeaveType {
  code: string;
  name: string;
  quota: string;
  accrual: string;
  carryForward: string;
  who: string;
  perEvent: string;
  paid: string;
}

export interface PreviewHoliday {
  date: string;
  name: string;
  isOptional: boolean;
}

export interface PreviewCalendar {
  name: string;
  isDefault: boolean;
  publicCount: number;
  optionalCount: number;
  /** "3 (any 2 a year)" or "0" */
  optionalText: string;
  months: Array<HolidayMonth<PreviewHoliday>>;
  moreHolidays: number;
}

export interface PreviewSetting {
  key: string;
  label: string;
  value: string;
}

export interface PolicyPreview {
  leaveTypes: PreviewLeaveType[];
  calendars: PreviewCalendar[];
  attendanceSettings: PreviewSetting[];
  leaveSettings: PreviewSetting[];
  /** Rows past PREVIEW_CAP that are not shown. */
  omitted: { leaveTypes: number; calendars: number; attendanceSettings: number; leaveSettings: number };
}

export type PolicyPreviewResult = { ok: true; preview: PolicyPreview } | { ok: false; message: string };

/** One label source for the Attendance and Leave settings pages, the preview and the AI draft. */
export const SETTING_LABELS: Readonly<Record<string, string>> = { ...FIELD_LABELS, ...LEAVE_SETTING_LABELS };

/** "unexplainedDayNudgeEnabled" becomes "Unexplained day nudge enabled". */
export function humaniseKey(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/** A readable name for a settings key; unknown keys are humanised, never shown raw. */
export function settingLabel(key: string): string {
  return SETTING_LABELS[key] ?? humaniseKey(key);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function text(v: unknown, fallback = ""): string {
  if (typeof v === "string") return v;
  return typeof v === "number" ? String(v) : fallback;
}
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
/** Lists longer than this show their first rows and a "N more not shown" count. */
export const PREVIEW_CAP = 500;
const MAX_DEPTH = 3;

/** "On" / "Off" for booleans, "Not set" for null, plain text for the rest. Depth-limited, never throws. */
export function settingValueText(value: unknown, depth = 0): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (depth >= MAX_DEPTH) return "…";
  if (Array.isArray(value)) return joinShown(value.map((v) => settingValueText(v, depth + 1)), value.length, "None");
  if (isRecord(value)) {
    const keys = Object.keys(value);
    return joinShown(keys.slice(0, 20).map((k) => `${k}: ${settingValueText(value[k], depth + 1)}`), keys.length, "None");
  }
  return "…";
}

function joinShown(parts: string[], total: number, empty: string): string {
  if (total === 0) return empty;
  const shown = parts.slice(0, 20).join(", ");
  return total > 20 ? `${shown} … (${total - 20} more)` : shown;
}

function settingRows(source: unknown): { rows: PreviewSetting[]; more: number } {
  if (!isRecord(source)) return { rows: [], more: 0 };
  const entries = Object.entries(source);
  return {
    rows: entries.slice(0, PREVIEW_CAP).map(([key, value]) => ({ key, label: settingLabel(key), value: settingValueText(value) })),
    more: Math.max(0, entries.length - PREVIEW_CAP)
  };
}

function leaveTypeRow(t: Record<string, unknown>): PreviewLeaveType {
  const carry = num(t.carryForwardMax);
  const genders = Array.isArray(t.scopeGenders) ? t.scopeGenders.slice(0, 10).map(String) : [];
  return {
    code: text(t.code, "?"),
    name: text(t.name, "?"),
    quota: days(num(t.annualQuota)),
    accrual: t.accrual === "MONTHLY_PRORATA" ? "Monthly" : "All at once",
    carryForward: carry > 0 ? days(carry) : "None",
    who: genderScopeText(genders) || "Everyone",
    perEvent: t.grantedPerEvent === true ? "Yes" : "No",
    paid: t.isPaid === false ? "No" : "Yes"
  };
}

function calendarRow(c: Record<string, unknown>): PreviewCalendar {
  const all: PreviewHoliday[] = (Array.isArray(c.holidays) ? c.holidays : []).filter(isRecord).map((h) => ({
    date: text(h.date).slice(0, 10),
    name: text(h.name, "Holiday"),
    // The export writes isOptional; accept optional too so a hand-made file still reads.
    isOptional: (h.isOptional ?? h.optional) === true
  })).filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.date));
  const optionalCount = all.filter((h) => h.isOptional).length;
  const max = typeof c.maxOptionalPerYear === "number" && Number.isFinite(c.maxOptionalPerYear) ? c.maxOptionalPerYear : null;
  return {
    name: text(c.name, "?"),
    isDefault: c.isDefault === true,
    publicCount: all.length - optionalCount,
    optionalCount,
    optionalText: max !== null && optionalCount > 0 ? `${optionalCount} (any ${max} a year)` : String(optionalCount),
    months: groupHolidaysByMonth(all.slice(0, PREVIEW_CAP)),
    moreHolidays: Math.max(0, all.length - PREVIEW_CAP)
  };
}

/** Parse the file text. Never throws: a bad file comes back as a message. */
export function parsePolicyPreview(content: string): PolicyPreviewResult {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(BOM, ""));
  } catch {
    return { ok: false, message: "This file is not valid JSON, so it cannot be shown here. The check below still reports what the server found." };
  }
  if (!isRecord(data) || data.format !== POLICY_FORMAT) {
    return { ok: false, message: "This is not a policy file. Download the policy from the source workspace and upload that file." };
  }
  try {
    const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
    const types = list(data.leaveTypes);
    const cals = list(data.holidayCalendars);
    const att = settingRows(data.attendanceSettings);
    const lv = settingRows(data.leaveSettings);
    return {
      ok: true,
      preview: {
        leaveTypes: types.slice(0, PREVIEW_CAP).map(leaveTypeRow),
        calendars: cals.slice(0, PREVIEW_CAP).map(calendarRow),
        attendanceSettings: att.rows,
        leaveSettings: lv.rows,
        omitted: { leaveTypes: Math.max(0, types.length - PREVIEW_CAP), calendars: Math.max(0, cals.length - PREVIEW_CAP), attendanceSettings: att.more, leaveSettings: lv.more }
      }
    };
  } catch {
    return { ok: false, message: "This file could not be shown here. The check below still reports what the server found." };
  }
}
