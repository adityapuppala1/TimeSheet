/**
 * 7.6 Import & export: move a workspace's HR policy and its current HR records between two
 * installations (for example a spreadsheet-run office going live, or a second production box).
 *
 * DATASETS (each: export, preview = a dry run that writes nothing, apply):
 *   - policy            JSON: attendance + leave settings, leave types (by code), holiday calendars
 *                       with their holidays (by name / date). Ids never travel: a setting or type
 *                       field that names a site or a person is left out and reported.
 *   - holidays          CSV  Calendar, Date, Name, Optional
 *   - leave-balances    CSV  Email, Employee code, Name, Leave type, Leave year, Balance
 *                       The balance is the TARGET: one ADJUSTMENT row moves today's balance to it, so
 *                       applying the same file twice changes nothing the second time.
 *   - leave-records     CSV  Email, Employee code, Name, Leave type, Start date, End date, Start half,
 *                       End half, Status, Reason. Only APPROVED rows are imported, through
 *                       leave.service.ts#applyLeave as trusted external leave (it debits the balance;
 *                       import records BEFORE balances so the balance file reconciles last).
 *   - wfh               CSV  Email, Employee code, Name, Date, Note (one row per day; approved).
 *   - optional-holidays CSV  Email, Employee code, Name, Calendar, Date (the restricted holidays taken).
 *   - attendance        export only, in the existing attendance CSV import format
 *                       (identifier, date, punch_in, punch_out, external_ref); import it with
 *                       Attendance → Integrations → Import CSV.
 *   Employees travel with the existing user CSV (Admin → Users → Import / Export).
 *
 * WHO: SUPER_ADMIN only (checked in the route and again here). Every apply is audited with counts,
 * never with the rows (they hold personal data).
 *
 * PEOPLE are matched by email, then employee code, then a name that only one person has.
 * Nothing is invented: a row that does not match a person, type, calendar or date is reported back
 * and skipped; the other rows still apply.
 */
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../utils/csv.js";
import { audit } from "./audit.service.js";
import { CSV_MAX_CHARS, CSV_MAX_ROWS, parseCsv } from "./attendance-csv.service.js";
import { attendanceSettingsBody, calendarBody, getAttendanceEntitlements, getAttendanceSettings } from "./attendance-settings.service.js";
import { isRealIsoDate } from "./user-csv.service.js";
import { adjustBalance, applyLeave, assertMayAdjustOwn, assertTypeHrRuleAllowed, getBalances, leaveSettingsBody, leaveTypeBody, leaveTypeColumns } from "./leave.service.js";
import { saveAttendanceSettings, saveLeaveSettings, validateAttendanceSettings, validateLeaveSettings } from "./settings-save.service.js";
import { recordImportedWfh } from "./work-from-home.service.js";
import { isEmployee, ACTIVE_EMPLOYEE_WHERE } from "./people-visibility.service.js";

export const TRANSFER_DATASETS = ["policy", "holidays", "leave-balances", "leave-records", "wfh", "optional-holidays", "attendance"] as const;
export type TransferDataset = (typeof TRANSFER_DATASETS)[number];
export const IMPORTABLE = new Set<TransferDataset>(["policy", "holidays", "leave-balances", "leave-records", "wfh", "optional-holidays"]);

export interface TransferRow {
  line: number;
  /** Who or what the row is about, for the preview table (a name, a type code, a calendar). */
  subject: string;
  action: "CREATE" | "UPDATE" | "ADJUST" | "UNCHANGED" | "SKIP";
  detail: string;
  errors: string[];
}

export interface TransferResult {
  dataset: TransferDataset;
  dryRun: boolean;
  rows: TransferRow[];
  counts: {
    total: number;
    applied: number;
    unchanged: number;
    skipped: number;
    errors: number;
  };
  /** Things the file asked for that were deliberately left out (ids, unknown keys). */
  notes: string[];
}

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const day = (k: string) => new Date(`${k}T00:00:00Z`);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function assertTransferRole(actor: { role: string }): void {
  if (actor.role !== "SUPER_ADMIN") throw new AppError(403, "Only a super admin can import or export HR data.");
}

/** The plan must include what the dataset touches. */
async function assertDatasetEntitled(dataset: TransferDataset) {
  const e = await getAttendanceEntitlements();
  if (!e.attendanceEnabled) throw new AppError(403, "Attendance is not included in this plan.");
  const needsLeave = dataset === "leave-balances" || dataset === "leave-records";
  if (needsLeave && !e.leaveManagementEnabled) throw new AppError(403, "Leave management is not included in this plan.");
  if (dataset === "wfh" && !e.hrPoliciesEnabled) throw new AppError(403, "HR policies (work from home) are not included in this plan.");
  return e;
}

/**
 * One row failing on its own becomes a SKIP with the reason, so a long file never stops half-way:
 * a refusal (AppError) or a row someone else wrote at the same moment (unique key). Anything else is
 * a real fault and stops the import (importDataset still audits it).
 */
function rowFailure(error: unknown): string {
  if (error instanceof AppError) return error.message;
  if ((error as { code?: unknown } | null)?.code === "P2002") return "Someone else added this at the same moment. Run the import again: it will show as unchanged.";
  throw error;
}

const rowSubject = (r: TableRow) => r.get("name") || r.get("email") || r.get("code") || r.get("calendar") || "?";

/** A workspace with calendars but no default gives unassigned people no holidays: the first one becomes the default. */
async function needsDefaultCalendar(): Promise<boolean> {
  return (await prisma.holidayCalendar.count({ where: { isDefault: true } })) === 0;
}

/* ------------------------------------------------------------------ *
 * CSV helpers
 * ------------------------------------------------------------------ */

function toCsv(head: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return UTF8_BOM + [head, ...rows].map((r) => r.map(csvCell).join(",")).join(CSV_EOL) + CSV_EOL;
}

export interface TableRow {
  line: number;
  get: (key: string) => string;
}

/** Header-keyed rows; headers matched case-, space- and underscore-insensitively. Pure. */
export function readTable(text: string, expected: Record<string, readonly string[]>): TableRow[] {
  if (text.length > CSV_MAX_CHARS) throw new AppError(413, `The file is over ${CSV_MAX_CHARS.toLocaleString()} characters. Split it and import in parts.`);
  const table = parseCsv(text.replace(/^\uFEFF/, "")).filter((r) => r.some((c) => c.trim() !== ""));
  if (table.length === 0) throw new AppError(422, "The file is empty.");
  if (table.length - 1 > CSV_MAX_ROWS) throw new AppError(413, `At most ${CSV_MAX_ROWS} rows per import.`);
  const norm = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, " ");
  const header = table[0].map(norm);
  const at: Record<string, number> = {};
  for (const [key, names] of Object.entries(expected)) {
    const wanted = names.map(norm);
    at[key] = header.findIndex((h) => wanted.includes(h));
  }
  return table.slice(1).map((r, i) => ({
    line: i + 2,
    get: (key: string) => (at[key] >= 0 ? (r[at[key]] ?? "").trim() : "")
  }));
}

const PERSON_COLUMNS = {
  email: ["Email", "Employee email"],
  code: ["Employee code", "Emp code", "Employee ID"],
  name: ["Name", "Employee", "Employee name"]
} as const;

/* ------------------------------------------------------------------ *
 * People matching: email → employee code → a name only one person has
 * ------------------------------------------------------------------ */

type PersonLite = {
  id: string;
  name: string;
  email: string;
  employeeCode: string | null;
  holidayCalendarId: string | null;
  accountType?: string | null;
};

export interface PeopleIndex {
  find(email: string, code: string, name: string): { person: PersonLite | null; problem: string | null };
}

const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Leave, balances and work from home are for employees: a row about another account says so instead of "no such person". */
function employeesOnly(found: ReturnType<PeopleIndex["find"]>): ReturnType<PeopleIndex["find"]> {
  if (!found.person || isEmployee(found.person)) return found;
  return { person: null, problem: `${found.person.name} is not tagged as an employee.` };
}

/** Pure: the lookup the import rows use. */
export function peopleIndexOf(people: readonly PersonLite[]): PeopleIndex {
  const all = indexOfAll(people);
  return { find: (email, code, name) => employeesOnly(all.find(email, code, name)) };
}

function indexOfAll(people: readonly PersonLite[]): PeopleIndex {
  const byEmail = new Map(people.map((p) => [p.email.toLowerCase(), p]));
  const byCode = new Map(people.filter((p) => p.employeeCode).map((p) => [p.employeeCode!.toLowerCase(), p]));
  const byName = new Map<string, PersonLite[]>();
  for (const p of people) byName.set(nameKey(p.name), [...(byName.get(nameKey(p.name)) ?? []), p]);
  return {
    find(email, code, name) {
      if (email) {
        const p = byEmail.get(email.toLowerCase());
        return p ? { person: p, problem: null } : { person: null, problem: `No person with the email ${email}.` };
      }
      if (code) {
        const p = byCode.get(code.toLowerCase());
        return p
          ? { person: p, problem: null }
          : {
              person: null,
              problem: `No person with the employee code ${code}.`
            };
      }
      if (name) {
        const list = byName.get(nameKey(name)) ?? [];
        if (list.length === 1) return { person: list[0], problem: null };
        return {
          person: null,
          problem: list.length ? `${list.length} people are called ${name}. Add their email or employee code.` : `No person called ${name}.`
        };
      }
      return {
        person: null,
        problem: "The row names no person (Email, Employee code or Name)."
      };
    }
  };
}

async function loadPeople(): Promise<PeopleIndex> {
  const people = await prisma.user.findMany({
    where: { deletedAt: null },
    select: {
      id: true,
      name: true,
      email: true,
      employeeCode: true,
      holidayCalendarId: true,
      accountType: true
    },
    take: 20_000
  });
  return peopleIndexOf(people);
}

const personOf = (index: PeopleIndex, r: TableRow) => index.find(r.get("email"), r.get("code"), r.get("name"));
const subjectOf = (person: PersonLite | null, r: TableRow) => person?.name ?? (r.get("name") || r.get("email") || r.get("code") || "?");

/** Pure: the counts the preview and the apply both show. */
export function finishTransfer(dataset: TransferDataset, dryRun: boolean, rows: TransferRow[], notes: string[] = []): TransferResult {
  const counts = {
    total: rows.length,
    applied: 0,
    unchanged: 0,
    skipped: 0,
    errors: 0
  };
  for (const r of rows) {
    if (r.errors.length) counts.errors++;
    else if (r.action === "UNCHANGED") counts.unchanged++;
    else if (r.action === "SKIP") counts.skipped++;
    else counts.applied++;
  }
  return { dataset, dryRun, rows, counts, notes };
}

/* ------------------------------------------------------------------ *
 * policy (JSON)
 * ------------------------------------------------------------------ */

/** Settings keys that hold ids or service-managed timestamps: never transferred. */
const SKIP_KEY = /(Id|Ids|At)$/;

function plain(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === "object" && typeof (value as { toNumber?: unknown }).toNumber === "function") return Number(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

function pick(source: Record<string, unknown>, keys: readonly string[], skipped: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (!(k in source)) continue;
    if (SKIP_KEY.test(k)) {
      if (source[k] != null) skipped.push(k);
      continue;
    }
    out[k] = plain(source[k]);
  }
  return out;
}

const ATTENDANCE_KEYS = Object.keys(attendanceSettingsBody.shape);
const LEAVE_KEYS = Object.keys(leaveSettingsBody.shape);
const TYPE_KEYS = Object.keys(leaveTypeBody.shape).filter((k) => k !== "scopeSiteIds");
const typeBodyNoSites = leaveTypeBody.omit({ scopeSiteIds: true });

export async function exportPolicy() {
  const [settings, types, calendars] = await Promise.all([
    getAttendanceSettings(),
    prisma.leaveType.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }]
    }),
    prisma.holidayCalendar.findMany({
      orderBy: { name: "asc" },
      include: { holidays: { orderBy: { date: "asc" } } }
    })
  ]);
  const ignored: string[] = [];
  const s = settings as unknown as Record<string, unknown>;
  return {
    format: "timesphere-hr-policy",
    version: 1,
    exportedAt: new Date().toISOString(),
    attendanceSettings: pick(s, ATTENDANCE_KEYS, ignored),
    leaveSettings: pick(s, LEAVE_KEYS, ignored),
    leaveTypes: types.map((t) => pick(t as unknown as Record<string, unknown>, TYPE_KEYS, ignored)),
    holidayCalendars: calendars.map((c) => ({
      name: c.name,
      description: c.description,
      isDefault: c.isDefault,
      maxOptionalPerYear: c.maxOptionalPerYear,
      scopeEmploymentTypes: c.scopeEmploymentTypes ?? null,
      holidays: c.holidays.map((h) => ({
        date: toKey(h.date),
        name: h.name,
        isOptional: h.isOptional
      }))
    }))
  };
}

const zodText = (e: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }) => e.issues.map((i) => `${i.path.map(String).join(".") || "value"}: ${i.message}`).join("; ");

async function upsertHoliday(calendarId: string, date: string, name: string, isOptional: boolean) {
  await prisma.holiday.upsert({
    where: { calendarId_date: { calendarId, date: day(date) } },
    create: {
      calendarId,
      date: day(date),
      name: name.slice(0, 120),
      isOptional
    },
    update: { name: name.slice(0, 120), isOptional }
  });
}

/**
 * A code already used here by a DIFFERENT type: updating it would rename that type and hand it the
 * other type's rules and balance history ("PL" = Privilege leave here, Paternity leave in the file).
 * Refused, with the fix named. Same name in another case is the same type. Pure.
 */
export function typeNameClash(currentName: string | undefined, incomingName: string | undefined): string | null {
  if (!currentName || !incomingName) return null;
  if (currentName.trim().toLowerCase() === incomingName.trim().toLowerCase()) return null;
  return `This workspace already uses this code for "${currentName}"; the file calls it "${incomingName}". Give one of them another code (or rename the type here first) so a code always means the same leave.`;
}

type Fields = Record<string, unknown>;
const skipRow = (line: number, subject: string, error: string): TransferRow => ({ line, subject, action: "SKIP", detail: "", errors: [error] });

/* ---- diff helpers: compare the file with what is stored, in the representation exportPolicy writes ---- */

/** Scope lists are sets: their order never counts. */
const SET_KEYS = new Set(["scopeEmploymentTypes", "scopeGenders", "scopeSiteIds"]);
const MAX_NAMED = 6;

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Fields).sort(([a], [b]) => a.localeCompare(b))) : v));
}

/** One comparable string per value: null and an empty list are the same ("everyone"), scope lists are sorted, numbers are numbers. Pure. */
export function canonicalValue(key: string, value: unknown): string {
  const v = plain(value);
  if (v == null || v === "") return "null"; // the save stores "" in a nullable text setting as NULL
  if (!Array.isArray(v)) return stableJson(v);
  if (!v.length) return "null";
  return stableJson(SET_KEYS.has(key) ? v.map(String).sort() : v);
}

/** The keys present in the file (not undefined) whose value differs from the stored one. Pure. */
export function changedKeys(incoming: Fields, current: Fields): string[] {
  return Object.keys(incoming).filter((k) => incoming[k] !== undefined && canonicalValue(k, incoming[k]) !== canonicalValue(k, current[k]));
}

/** "a, b, c" with at most six names, then "+N more". Pure. */
export function nameKeys(keys: readonly string[]): string {
  return keys.length > MAX_NAMED ? `${keys.slice(0, MAX_NAMED).join(", ")} +${keys.length - MAX_NAMED} more` : keys.join(", ");
}

const subsetOf = (source: Fields, keys: readonly string[]): Fields => Object.fromEntries(keys.map((k) => [k, source[k]]));

/* ---- leave types ---- */

interface ExistingType {
  id: string;
  name: string;
  fields: Fields;
}
type IncomingType = z.infer<ReturnType<typeof leaveTypeBody.partial>>;

async function parseIncomingType(raw: unknown, line: number, skipped: string[]): Promise<{ row: TransferRow } | { data: IncomingType; subject: string }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { row: skipRow(line, "Leave type", "Each leave type must be an object.") };
  const source = raw as Fields;
  const subject = `Leave type ${String(source.code ?? "?")}`;
  const parsed = leaveTypeBody.partial().safeParse(pick(source, TYPE_KEYS, skipped));
  if (!parsed.success || !parsed.data.code) return { row: skipRow(line, subject, parsed.success ? "The type has no code." : zodText(parsed.error)) };
  try {
    await assertTypeHrRuleAllowed(parsed.data);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { row: skipRow(line, subject, error.message) };
  }
  return { data: parsed.data, subject };
}

async function updateTypeRow(line: number, subject: string, data: IncomingType, current: ExistingType, dryRun: boolean): Promise<TransferRow> {
  const changed = changedKeys(data as Fields, current.fields);
  if (!changed.length) return { line, subject, action: "UNCHANGED", detail: data.name ?? "", errors: [] };
  if (!dryRun) await prisma.leaveType.update({ where: { id: current.id }, data: leaveTypeColumns(subsetOf(data as Fields, changed) as IncomingType) });
  return { line, subject, action: "UPDATE", detail: `${data.name ?? current.name} — changes: ${nameKeys(changed)}`, errors: [] };
}

async function createTypeRow(line: number, subject: string, data: IncomingType, existing: Map<string, ExistingType>, dryRun: boolean): Promise<TransferRow> {
  const full = typeBodyNoSites.safeParse(data);
  if (!full.success) return skipRow(line, subject, zodText(full.error));
  if (!dryRun) {
    const created = await prisma.leaveType.create({ data: leaveTypeColumns(full.data) });
    existing.set(created.code, { id: created.id, name: created.name, fields: {} });
  }
  return { line, subject, action: "CREATE", detail: full.data.name, errors: [] };
}

async function policyTypeRow(raw: unknown, line: number, existing: Map<string, ExistingType>, dryRun: boolean, skipped: string[]): Promise<TransferRow> {
  const parsed = await parseIncomingType(raw, line, skipped);
  if ("row" in parsed) return parsed.row;
  const { data, subject } = parsed;
  const current = existing.get(data.code as string);
  const clash = typeNameClash(current?.name, data.name);
  if (clash) return skipRow(line, subject, clash);
  return current ? updateTypeRow(line, subject, data, current, dryRun) : createTypeRow(line, subject, data, existing, dryRun);
}

async function policyTypes(list: Array<Record<string, unknown>>, dryRun: boolean, skipped: string[], rows: TransferRow[]) {
  const stored = await prisma.leaveType.findMany();
  const existing = new Map<string, ExistingType>(
    stored.map((t) => [t.code, { id: t.id, name: t.name, fields: pick(t as unknown as Fields, TYPE_KEYS, []) }])
  );
  for (const raw of list) {
    try {
      rows.push(await policyTypeRow(raw, rows.length + 1, existing, dryRun, skipped));
    } catch (error) {
      rows.push(skipRow(rows.length + 1, "Leave type", rowFailure(error)));
    }
  }
}

/* ---- holiday calendars ---- */

interface IncomingCalendar {
  name: string;
  /** undefined = the key is not in the file: stored value stays, no change reported. */
  description?: string | null;
  max?: number | null;
  scope: string[] | null;
  isDefault: boolean;
  holidays: Array<{ date: string; name: string; isOptional: boolean }>;
  dropped: number;
}
interface StoredCalendar {
  id: string;
  description?: string | null;
  maxOptionalPerYear?: number | null;
  scopeEmploymentTypes?: unknown;
  isDefault?: boolean;
  holidays?: Array<{ date: Date; name: string; isOptional: boolean }>;
}

/** Two rows on one date are one holiday: the last wins, as the sequential upserts would leave it. */
const lastPerDate = <T extends { date: string }>(list: T[]): T[] => [...new Map(list.map((h) => [h.date, h])).values()];

const numberOrNull = (v: unknown) => (v == null ? null : Number(v));
const textOrNull = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : null);

function parseIncomingCalendar(c: unknown, line: number): { row: TransferRow } | { calendar: IncomingCalendar } {
  if (!c || typeof c !== "object" || Array.isArray(c)) return { row: skipRow(line, "Holiday calendar", "Each calendar must be an object.") };
  const src = c as Fields;
  const name = typeof src.name === "string" ? src.name.trim().slice(0, 120) : "";
  if (!name) return { row: skipRow(line, "Holiday calendar", "A calendar has no name.") };
  const subject = `Calendar ${name}`;
  const max = "maxOptionalPerYear" in src ? numberOrNull(src.maxOptionalPerYear) : undefined;
  if (max != null && !(Number.isInteger(max) && max >= 0 && max <= 366)) return { row: skipRow(line, subject, "maxOptionalPerYear must be a whole number from 0 to 366.") };
  const scope = calendarBody.shape.scopeEmploymentTypes.safeParse(src.scopeEmploymentTypes ?? null);
  if (!scope.success) return { row: skipRow(line, subject, "scopeEmploymentTypes may list only FULL_TIME, PART_TIME, CONTRACT and INTERN.") };
  const all = Array.isArray(src.holidays) ? (src.holidays as Fields[]) : [];
  const good = all.filter((h) => isRealIsoDate(String(h?.date ?? "")) && String(h?.name ?? "").trim());
  return {
    calendar: {
      name,
      description: "description" in src ? textOrNull(src.description) : undefined,
      max,
      scope: scope.data ?? null,
      isDefault: src.isDefault === true,
      holidays: lastPerDate(good.map((h) => ({ date: String(h.date), name: String(h.name).slice(0, 120), isOptional: h.isOptional === true }))),
      dropped: all.length - good.length
    }
  };
}

/** Which calendar columns would change (the same fields exportPolicy writes). Pure. */
export function calendarFieldChanges(incoming: Pick<IncomingCalendar, "description" | "max" | "scope" | "isDefault">, stored: StoredCalendar): string[] {
  const changed: string[] = [];
  if (incoming.description !== undefined && incoming.description !== (stored.description ?? null)) changed.push("description");
  if (incoming.max !== undefined && incoming.max !== (stored.maxOptionalPerYear ?? null)) changed.push("maxOptionalPerYear");
  // Apply only ever sets a non-empty scope (an empty one leaves the stored scope alone), so only that is a change.
  if (incoming.scope?.length && canonicalValue("scopeEmploymentTypes", incoming.scope) !== canonicalValue("scopeEmploymentTypes", stored.scopeEmploymentTypes)) changed.push("scopeEmploymentTypes");
  if (incoming.isDefault && !stored.isDefault) changed.push("isDefault");
  return changed;
}

/** The holidays that are new, or differ from the stored one on the same date. Pure. */
export function holidayChanges(incoming: IncomingCalendar["holidays"], stored: StoredCalendar["holidays"]) {
  const byDate = new Map((stored ?? []).map((h) => [toKey(h.date), h]));
  const added: IncomingCalendar["holidays"] = [];
  const renamed: IncomingCalendar["holidays"] = [];
  const flagged: IncomingCalendar["holidays"] = [];
  for (const h of incoming) {
    const have = byDate.get(h.date);
    if (!have) added.push(h);
    else if (have.name !== h.name) renamed.push(h);
    else if (have.isOptional !== h.isOptional) flagged.push(h);
  }
  return { added, renamed, flagged, all: [...added, ...renamed, ...flagged] };
}

function calendarDetail(changes: ReturnType<typeof holidayChanges>, fields: string[], total: number): string {
  const parts = [
    changes.added.length ? `${changes.added.length} holiday(s) new` : "",
    changes.renamed.length ? `${changes.renamed.length} renamed` : "",
    changes.flagged.length ? `${changes.flagged.length} optional flag changed` : "",
    fields.length ? `changes: ${nameKeys(fields)}` : ""
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : `${total} holiday(s)`;
}

async function makeDefaultCalendar(id: string) {
  await prisma.$transaction([
    prisma.holidayCalendar.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } }),
    prisma.holidayCalendar.update({ where: { id }, data: { isDefault: true } })
  ]);
}

async function writeCalendar(c: IncomingCalendar, stored: StoredCalendar | null, fields: string[], holidays: IncomingCalendar["holidays"]) {
  const data = {
    description: c.description,
    maxOptionalPerYear: c.max,
    ...(c.scope?.length ? { scopeEmploymentTypes: c.scope as Prisma.InputJsonValue } : {})
  };
  let id = stored?.id;
  if (!id) id = (await prisma.holidayCalendar.create({ data: { name: c.name, ...data, isDefault: await needsDefaultCalendar() } })).id;
  else if (fields.some((f) => f !== "isDefault")) await prisma.holidayCalendar.update({ where: { id }, data });
  if (c.isDefault && (!stored || fields.includes("isDefault"))) await makeDefaultCalendar(id);
  for (const h of holidays) await upsertHoliday(id, h.date, h.name, h.isOptional);
}

async function policyCalendarRow(raw: unknown, line: number, dryRun: boolean): Promise<TransferRow> {
  const parsed = parseIncomingCalendar(raw, line);
  if ("row" in parsed) return parsed.row;
  const c = parsed.calendar;
  const subject = `Calendar ${c.name}`;
  const errors = c.dropped ? [`${c.dropped} holiday(s) without a real date or a name were left out.`] : [];
  const stored = (await prisma.holidayCalendar.findUnique({
    where: { name: c.name },
    select: { id: true, description: true, maxOptionalPerYear: true, scopeEmploymentTypes: true, isDefault: true, holidays: { select: { date: true, name: true, isOptional: true } } }
  })) as StoredCalendar | null;
  if (!stored) {
    if (!dryRun) await writeCalendar(c, null, [], c.holidays);
    return { line, subject, action: "CREATE", detail: `${c.holidays.length} holiday(s)${c.isDefault ? ", default calendar" : ""}`, errors };
  }
  const fields = calendarFieldChanges(c, stored);
  const changes = holidayChanges(c.holidays, stored.holidays);
  if (!fields.length && !changes.all.length) return { line, subject, action: "UNCHANGED", detail: `${c.holidays.length} holiday(s)`, errors };
  if (!dryRun) await writeCalendar(c, stored, fields, changes.all);
  return { line, subject, action: "UPDATE", detail: calendarDetail(changes, fields, c.holidays.length), errors };
}

async function policyCalendars(list: Array<Record<string, unknown>>, dryRun: boolean, rows: TransferRow[]) {
  for (const c of list) {
    try {
      rows.push(await policyCalendarRow(c, rows.length + 1, dryRun));
    } catch (error) {
      rows.push(skipRow(rows.length + 1, "Holiday calendar", rowFailure(error)));
    }
  }
}

/* ---- settings sections ---- */

const NO_LEAVE_PLAN = "Leave management is not included in this plan.";

/** Saves a section through the real save function; a refusal (plan gate, rule) comes back as its message. */
async function saveSettingsSection(attendance: boolean, actorId: string, body: Fields, dryRun: boolean): Promise<string | null> {
  try {
    // A preview runs the same checks as a save (read-only), so it cannot say UPDATE where apply would refuse.
    if (dryRun) {
      if (attendance) await validateAttendanceSettings(body as never);
      else await validateLeaveSettings(body as never);
    } else if (attendance) await saveAttendanceSettings(actorId, body as never);
    else await saveLeaveSettings(actorId, body as never);
    return null;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return error.message;
  }
}

async function policySettings(key: "attendanceSettings" | "leaveSettings", raw: unknown, ctx: { actorId: string; dryRun: boolean; leaveEntitled: boolean; skipped: string[]; rows: TransferRow[] }) {
  if (!raw || typeof raw !== "object") return;
  const { rows } = ctx;
  const attendance = key === "attendanceSettings";
  const subject = attendance ? "Attendance settings" : "Leave settings";
  const line = rows.length + 1;
  if (!attendance && !ctx.leaveEntitled) {
    rows.push(skipRow(line, subject, NO_LEAVE_PLAN));
    return;
  }
  const keys = attendance ? ATTENDANCE_KEYS : LEAVE_KEYS;
  const parsed = (attendance ? attendanceSettingsBody : leaveSettingsBody).safeParse(pick(raw as Fields, keys, ctx.skipped));
  if (!parsed.success) {
    rows.push(skipRow(line, subject, zodText(parsed.error)));
    return;
  }
  const current = pick((await getAttendanceSettings()) as unknown as Fields, keys, []);
  const changed = changedKeys(parsed.data as Fields, current);
  if (!changed.length) {
    rows.push({ line, subject, action: "UNCHANGED", detail: `${Object.keys(parsed.data).length} setting(s)`, errors: [] });
    return;
  }
  const refused = await saveSettingsSection(attendance, ctx.actorId, subsetOf(parsed.data as Fields, changed), ctx.dryRun);
  if (refused) {
    rows.push(skipRow(line, subject, refused));
    return;
  }
  rows.push({ line, subject, action: "UPDATE", detail: `changes: ${nameKeys(changed)}`, errors: [] });
}

export async function transferPolicy(actorId: string, doc: unknown, dryRun: boolean, leaveEntitled: boolean): Promise<TransferResult> {
  if (!doc || typeof doc !== "object" || (doc as { format?: unknown }).format !== "timesphere-hr-policy") {
    throw new AppError(422, "This is not a TimeSphere HR policy file (format timesphere-hr-policy).");
  }
  const d = doc as Record<string, unknown>;
  const rows: TransferRow[] = [];
  const skipped: string[] = [];
  // Leave types first: the leave settings (leave on, comp-off type code) may need them.
  const types = Array.isArray(d.leaveTypes) ? (d.leaveTypes as Array<Record<string, unknown>>) : [];
  if (leaveEntitled) await policyTypes(types, dryRun, skipped, rows);
  else for (const t of types) rows.push(skipRow(rows.length + 1, `Leave type ${String((t as { code?: unknown } | null)?.code ?? "?")}`, NO_LEAVE_PLAN));
  await policyCalendars(Array.isArray(d.holidayCalendars) ? (d.holidayCalendars as Array<Record<string, unknown>>) : [], dryRun, rows);

  const ctx = { actorId, dryRun, leaveEntitled, skipped, rows };
  await policySettings("attendanceSettings", d.attendanceSettings, ctx);
  await policySettings("leaveSettings", d.leaveSettings, ctx);

  const notes = ["Leave type site scopes are not transferred: sites differ between workspaces."];
  if (skipped.length) notes.unshift(`Not transferred (they name sites, people or types by id, or are set by the system): ${[...new Set(skipped)].join(", ")}. Set them again on this workspace.`);
  return finishTransfer("policy", dryRun, rows, notes);
}

/* ------------------------------------------------------------------ *
 * holidays (CSV)
 * ------------------------------------------------------------------ */

export async function exportHolidays(): Promise<string> {
  const rows = await prisma.holiday.findMany({
    include: { calendar: { select: { name: true } } },
    orderBy: [{ calendarId: "asc" }, { date: "asc" }],
    take: 20_000
  });
  return toCsv(
    ["Calendar", "Date", "Name", "Optional"],
    rows.map((h) => [h.calendar.name, toKey(h.date), h.name, h.isOptional ? "Yes" : "No"])
  );
}

/** Runs one row function per table line; a fault on a line becomes that line's SKIP row. */
async function collectRows(table: TableRow[], rowFn: (r: TableRow) => Promise<TransferRow>, subjectFor: (r: TableRow) => string = rowSubject): Promise<TransferRow[]> {
  const out: TransferRow[] = [];
  for (const r of table) {
    try {
      out.push(await rowFn(r));
    } catch (error) {
      out.push(skipRow(r.line, subjectFor(r), rowFailure(error)));
    }
  }
  return out;
}

const yes = (v: string) => /^(y|yes|true|1|optional|restricted|rh)$/i.test(v.trim());

type CalendarLite = { id: string; name: string };

function holidayRowErrors(cal: string, date: string, name: string): string[] {
  const errors: string[] = [];
  if (!cal) errors.push("Calendar is empty.");
  if (!isRealIsoDate(date)) errors.push(`Date "${date}" is not a real date (YYYY-MM-DD).`);
  if (!name) errors.push("Name is empty.");
  else if (name.length > 120) errors.push("Name is longer than 120 characters.");
  return errors;
}

async function holidayAction(calendar: CalendarLite | undefined, date: string, name: string, optional: boolean): Promise<TransferRow["action"]> {
  if (!calendar) return "CREATE";
  const existing = await prisma.holiday.findUnique({
    where: { calendarId_date: { calendarId: calendar.id, date: day(date) } },
    select: { name: true, isOptional: true }
  });
  if (!existing) return "CREATE";
  return existing.name === name && existing.isOptional === optional ? "UNCHANGED" : "UPDATE";
}

async function writeHoliday(calendars: Map<string, CalendarLite>, cal: string, date: string, name: string, optional: boolean) {
  let calendar = calendars.get(cal.toLowerCase());
  if (!calendar) {
    calendar = await prisma.holidayCalendar.create({
      data: { name: cal.slice(0, 120), isDefault: await needsDefaultCalendar() },
      select: { id: true, name: true }
    });
    calendars.set(cal.toLowerCase(), calendar);
  }
  await upsertHoliday(calendar.id, date, name, optional);
}

export async function transferHolidays(text: string, dryRun: boolean): Promise<TransferResult> {
  const table = readTable(text, {
    calendar: ["Calendar", "Holiday calendar"],
    date: ["Date"],
    name: ["Name", "Holiday", "Occasion"],
    optional: ["Optional", "Restricted", "Type"]
  });
  const calendars = new Map<string, CalendarLite>((await prisma.holidayCalendar.findMany({ select: { id: true, name: true } })).map((c) => [c.name.toLowerCase(), c]));
  const seen = new Set<string>();
  const out = await collectRows(table, async (r) => {
    const cal = r.get("calendar");
    const date = r.get("date");
    const name = r.get("name");
    const errors = holidayRowErrors(cal, date, name);
    const key = `${cal.toLowerCase()}|${date}`;
    if (!errors.length && seen.has(key)) errors.push("The same calendar and date appear twice in this file.");
    seen.add(key);
    if (errors.length) return { line: r.line, subject: `${cal || "?"} ${date}`, action: "SKIP", detail: name, errors };
    const optional = yes(r.get("optional"));
    const isNewCalendar = !calendars.has(cal.toLowerCase());
    const action = await holidayAction(calendars.get(cal.toLowerCase()), date, name, optional);
    if (!dryRun && action !== "UNCHANGED") await writeHoliday(calendars, cal, date, name, optional);
    const note = `${optional ? " (optional)" : ""}${isNewCalendar ? " (new calendar)" : ""}`;
    return { line: r.line, subject: `${cal} ${date}`, action, detail: `${name}${note}`, errors: [] };
  });
  return finishTransfer("holidays", dryRun, out);
}

/* ------------------------------------------------------------------ *
 * leave-balances (CSV): the balance column is the target
 * ------------------------------------------------------------------ */

export async function exportBalances(): Promise<string> {
  const people = await prisma.user.findMany({
    where: ACTIVE_EMPLOYEE_WHERE,
    select: { id: true, name: true, email: true, employeeCode: true },
    orderBy: { name: "asc" },
    take: 5000
  });
  const lines: unknown[][] = [];
  for (const p of people) {
    const b = await getBalances(p.id);
    for (const row of b.balances) lines.push([p.email, p.employeeCode ?? "", p.name, row.leaveType.code, b.leaveYear, row.balance]);
  }
  return toCsv(["Email", "Employee code", "Name", "Leave type", "Leave year", "Balance"], lines);
}

type TypeLite = { id: string; code: string; name: string };
const typeOf = (types: readonly TypeLite[], v: string) => types.find((t) => t.code.toLowerCase() === v.toLowerCase() || t.name.toLowerCase() === v.toLowerCase()) ?? null;

/** Pure: the row checks of a balance line. */
export function balanceRowProblems(balanceText: string, yearText: string): string[] {
  const errors: string[] = [];
  const target = Number(balanceText);
  if (balanceText === "" || !Number.isFinite(target) || Math.abs(target) > 366) errors.push(`Balance "${balanceText}" is not a number of days.`);
  else if (Math.round(target * 100) !== Math.round(target * 10_000) / 100) errors.push("Balance can have at most two decimals.");
  if (yearText !== "") {
    const year = Number(yearText);
    if (!(Number.isInteger(year) && year >= 2000 && year <= 2100)) errors.push(`Leave year "${yearText}" is not a year.`);
  }
  return errors;
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

export async function transferBalances(actorId: string, text: string, dryRun: boolean): Promise<TransferResult> {
  const table = readTable(text, {
    ...PERSON_COLUMNS,
    type: ["Leave type", "Type", "Leave type code"],
    year: ["Leave year", "Year"],
    balance: ["Balance", "Closing balance"]
  });
  const [index, types] = await Promise.all([loadPeople(), prisma.leaveType.findMany({ select: { id: true, code: true, name: true } })]);
  const cache = new Map<string, Awaited<ReturnType<typeof getBalances>>>();
  const seen = new Set<string>();
  const balanceSubject = (idx: PeopleIndex, list: readonly TypeLite[], r: TableRow) => `${subjectOf(personOf(idx, r).person, r)} · ${typeOf(list, r.get("type"))?.code ?? r.get("type")}`;
  const out = await collectRows(
    table,
    async (r) => {
    const { person, problem } = personOf(index, r);
    const type = typeOf(types, r.get("type"));
    const yearText = r.get("year");
    const errors = [...(problem ? [problem] : []), ...(type ? [] : [`Unknown leave type "${r.get("type")}". Use a leave type code.`]), ...balanceRowProblems(r.get("balance"), yearText)];
    const subject = balanceSubject(index, types, r);
    if (errors.length || !person || !type) return { line: r.line, subject, action: "SKIP", detail: "", errors };
    const target = Number(r.get("balance"));
    const cacheKey = `${person.id}|${yearText}`;
    if (!cache.has(cacheKey)) cache.set(cacheKey, await getBalances(person.id, { year: yearText ? Number(yearText) : undefined }));
    const balances = cache.get(cacheKey)!;
    // A blank year means the current leave year: the same year as a row that names it, so the duplicate check uses the resolved one.
    const dupKey = `${person.id}|${type.id}|${balances.leaveYear}`;
    if (seen.has(dupKey)) return skipRow(r.line, subject, "The same person, type and year appear twice in this file.");
    seen.add(dupKey);
    const current = balances.balances.find((b) => b.leaveType.id === type.id);
    if (!current) return skipRow(r.line, subject, `${type.code} does not apply to this person (policy scope).`);
    const delta = r2(target - current.balance);
    if (delta === 0) return { line: r.line, subject, action: "UNCHANGED", detail: `${current.balance} day(s) already`, errors: [] };
    // The preview says no where the import would (adjustBalance).
    if (person.id === actorId) await assertMayAdjustOwn({ id: actorId, role: "SUPER_ADMIN" });
    if (!dryRun) await adjustBalance({ id: actorId, role: "SUPER_ADMIN" }, { userId: person.id, leaveTypeId: type.id, leaveYear: balances.leaveYear, delta, reason: `Imported balance: set to ${target}` });
    return { line: r.line, subject, action: "ADJUST", detail: `${current.balance} → ${target} (${signed(delta)}) in ${balances.leaveYear}`, errors: [] };
    },
    (r) => balanceSubject(index, types, r)
  );
  return finishTransfer("leave-balances", dryRun, out);
}

/* ------------------------------------------------------------------ *
 * leave-records (CSV): approved history, as trusted external leave
 * ------------------------------------------------------------------ */

export async function exportRecords(from: string, to: string): Promise<string> {
  const rows = await prisma.leaveRequest.findMany({
    where: {
      startDate: { lte: day(to) },
      endDate: { gte: day(from) },
      status: { in: ["APPROVED", "PENDING"] }
    },
    include: {
      user: { select: { name: true, email: true, employeeCode: true } },
      leaveType: { select: { code: true } }
    },
    orderBy: [{ startDate: "asc" }],
    take: 50_000
  });
  // The reason stays behind: it may hold health information and does not need to travel.
  return toCsv(
    ["Email", "Employee code", "Name", "Leave type", "Start date", "End date", "Start half", "End half", "Days", "Status", "Reason"],
    rows.map((r) => [r.user.email, r.user.employeeCode ?? "", r.user.name, r.leaveType.code, toKey(r.startDate), toKey(r.endDate), r.startHalf, r.endHalf, Number(r.days), r.status, ""])
  );
}

const HALVES = new Set(["FULL", "FIRST_HALF", "SECOND_HALF"]);
const half = (v: string) => v.toUpperCase().replace(/[\s-]+/g, "_");

/** Pure: the shape checks of a leave record line. */
export function recordRowProblems(start: string, end: string, startHalf: string, endHalf: string): string[] {
  const errors: string[] = [];
  if (!isRealIsoDate(start)) errors.push(`Start date "${start}" is not a real date (YYYY-MM-DD).`);
  if (!isRealIsoDate(end)) errors.push(`End date "${end}" is not a real date (YYYY-MM-DD).`);
  else if (isRealIsoDate(start) && end < start) errors.push("End date is before the start date.");
  if (!HALVES.has(startHalf) || !HALVES.has(endHalf)) errors.push("Start half and End half must be FULL, FIRST_HALF or SECOND_HALF.");
  return errors;
}

async function applyRecord(actorId: string, line: number, subject: string, args: { personId: string; type: TypeLite; start: string; end: string; startHalf: string; endHalf: string; reason: string; dedupeKey: string }): Promise<TransferRow> {
  try {
    const result = await applyLeave({
      userId: args.personId,
      leaveTypeId: args.type.id,
      startDate: args.start,
      endDate: args.end,
      startHalf: args.startHalf as never,
      endHalf: args.endHalf as never,
      reason: args.reason.slice(0, 500) || "Imported leave record",
      source: "CSV",
      actorId,
      dedupeKey: args.dedupeKey,
      externalRef: args.dedupeKey,
      trustedApproval: true,
      external: true
    });
    return { line, subject, action: "CREATE", detail: `${args.start} to ${args.end}, ${result.request.days} day(s)`, errors: [] };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return skipRow(line, subject, error.message);
  }
}

export async function transferRecords(actorId: string, text: string, dryRun: boolean): Promise<TransferResult> {
  const table = readTable(text, {
    ...PERSON_COLUMNS,
    type: ["Leave type", "Type", "Leave type code"],
    start: ["Start date", "From", "Start"],
    end: ["End date", "To", "End"],
    startHalf: ["Start half"],
    endHalf: ["End half"],
    status: ["Status"],
    reason: ["Reason", "Note"]
  });
  const [index, types] = await Promise.all([loadPeople(), prisma.leaveType.findMany({ select: { id: true, code: true, name: true } })]);
  const out = await collectRows(table, async (r) => {
    const { person, problem } = personOf(index, r);
    const type = typeOf(types, r.get("type"));
    const start = r.get("start");
    const end = r.get("end") || start;
    const startHalf = half(r.get("startHalf") || "FULL");
    const endHalf = half(r.get("endHalf") || (start === end ? startHalf : "FULL"));
    const status = (r.get("status") || "APPROVED").toUpperCase();
    const errors = [...(problem ? [problem] : []), ...(type ? [] : [`Unknown leave type "${r.get("type")}".`]), ...recordRowProblems(start, end, startHalf, endHalf)];
    const subject = `${subjectOf(person, r)} · ${type?.code ?? r.get("type")} ${start}`;
    if (status !== "APPROVED") return { line: r.line, subject, action: "SKIP", detail: `Status ${status}: only approved leave is imported.`, errors: [] };
    if (errors.length || !person || !type) return { line: r.line, subject, action: "SKIP", detail: "", errors };
    const dedupeKey = "IMPORT:" + crypto.createHash("sha256").update([person.id, type.code, start, end, startHalf, endHalf].join("|")).digest("hex").slice(0, 40);
    if (await prisma.leaveRequest.findUnique({ where: { dedupeKey }, select: { id: true } })) return { line: r.line, subject, action: "UNCHANGED", detail: "Already imported.", errors: [] };
    if (dryRun) return { line: r.line, subject, action: "CREATE", detail: `${start} to ${end}`, errors: [] };
    return applyRecord(actorId, r.line, subject, { personId: person.id, type, start, end, startHalf, endHalf, reason: r.get("reason"), dedupeKey });
  });
  return finishTransfer("leave-records", dryRun, out);
}

/* ------------------------------------------------------------------ *
 * wfh (CSV): one approved day per row
 * ------------------------------------------------------------------ */

export async function exportWfh(from: string, to: string): Promise<string> {
  const rows = await prisma.workFromHomeRequest.findMany({
    where: {
      startDate: { lte: day(to) },
      endDate: { gte: day(from) },
      status: { in: ["APPROVED", "PENDING"] }
    },
    include: {
      user: { select: { name: true, email: true, employeeCode: true } }
    },
    orderBy: { startDate: "asc" },
    take: 50_000
  });
  const lines: unknown[][] = [];
  for (const r of rows) {
    const days = Array.isArray(r.dayKeys) ? (r.dayKeys as string[]) : [];
    for (const d of days) if (d >= from && d <= to) lines.push([r.user.email, r.user.employeeCode ?? "", r.user.name, d, r.status, ""]);
  }
  return toCsv(["Email", "Employee code", "Name", "Date", "Status", "Note"], lines);
}

const WFH_OUTCOMES = {
  DUPLICATE: { action: "UNCHANGED", detail: "Already imported.", errors: [] as string[] },
  NOT_WORKING_DAY: { action: "SKIP", detail: "", errors: ["Not a working day for this person (weekend or holiday)."] }
} as const;

export async function transferWfh(actorId: string, text: string, dryRun: boolean): Promise<TransferResult> {
  const table = readTable(text, {
    ...PERSON_COLUMNS,
    date: ["Date", "WFH date"],
    status: ["Status"],
    note: ["Note", "Reason"]
  });
  const index = await loadPeople();
  const out = await collectRows(table, async (r) => {
    const { person, problem } = personOf(index, r);
    const date = r.get("date");
    const status = (r.get("status") || "APPROVED").toUpperCase();
    const errors = [...(problem ? [problem] : []), ...(isRealIsoDate(date) ? [] : [`Date "${date}" is not a real date (YYYY-MM-DD).`])];
    const subject = `${subjectOf(person, r)} · ${date}`;
    if (status !== "APPROVED") return { line: r.line, subject, action: "SKIP", detail: `Status ${status}: only approved days are imported.`, errors: [] };
    if (errors.length || !person) return { line: r.line, subject, action: "SKIP", detail: "", errors };
    const { outcome, overQuota } = await recordImportedWfh({ userId: person.id, date, note: r.get("note").slice(0, 500) || null, actorId, dryRun });
    const known = WFH_OUTCOMES[outcome as keyof typeof WFH_OUTCOMES];
    if (known) return { line: r.line, subject, ...known, errors: [...known.errors] };
    return { line: r.line, subject, action: "CREATE", detail: overQuota ? "Over the quarter's quota: imported and flagged." : "", errors: [] };
  });
  return finishTransfer("wfh", dryRun, out);
}

/* ------------------------------------------------------------------ *
 * optional-holidays (CSV): the restricted holidays people took
 * ------------------------------------------------------------------ */

export async function exportOptIns(): Promise<string> {
  const rows = await prisma.holidayOptIn.findMany({
    include: {
      user: { select: { name: true, email: true, employeeCode: true } },
      holiday: { include: { calendar: { select: { name: true } } } }
    },
    orderBy: { createdAt: "asc" },
    take: 50_000
  });
  return toCsv(
    ["Email", "Employee code", "Name", "Calendar", "Date", "Holiday"],
    rows.map((o) => [o.user.email, o.user.employeeCode ?? "", o.user.name, o.holiday.calendar.name, toKey(o.holiday.date), o.holiday.name])
  );
}

type OptionalHoliday = { id: string; date: Date; name: string; calendarId: string; calendar: { name: string; isDefault: boolean } };

/** The named calendar; else the person's own calendar; else the default calendar. Pure. */
export function pickOptionalHoliday(onDate: readonly OptionalHoliday[], cal: string, personCalendarId: string | null | undefined): OptionalHoliday | undefined {
  if (cal) return onDate.find((h) => h.calendar.name.toLowerCase() === cal);
  return onDate.find((h) => h.calendarId === personCalendarId) ?? onDate.find((h) => h.calendar.isDefault);
}

export async function transferOptIns(text: string, dryRun: boolean): Promise<TransferResult> {
  const table = readTable(text, {
    ...PERSON_COLUMNS,
    calendar: ["Calendar", "Holiday calendar"],
    date: ["Date"]
  });
  const [index, holidays] = await Promise.all([
    loadPeople(),
    prisma.holiday.findMany({
      where: { isOptional: true },
      select: { id: true, date: true, name: true, calendarId: true, calendar: { select: { name: true, isDefault: true } } },
      take: 20_000
    })
  ]);
  const seen = new Set<string>();
  const out = await collectRows(table, async (r) => {
    const { person, problem } = personOf(index, r);
    const date = r.get("date");
    const cal = r.get("calendar").toLowerCase();
    const errors = [...(problem ? [problem] : []), ...(isRealIsoDate(date) ? [] : [`Date "${date}" is not a real date (YYYY-MM-DD).`])];
    const subject = `${subjectOf(person, r)} · ${date}`;
    if (errors.length || !person) return { line: r.line, subject, action: "SKIP", detail: "", errors };
    const holiday = pickOptionalHoliday(
      holidays.filter((h) => toKey(h.date) === date),
      cal,
      person.holidayCalendarId
    );
    const inCalendar = cal ? " in " + r.get("calendar") : "";
    if (!holiday) return skipRow(r.line, subject, `No optional holiday on ${date}${inCalendar}. Import the holidays first.`);
    const pair = `${person.id}|${holiday.id}`;
    const existing = seen.has(pair) || (await prisma.holidayOptIn.findUnique({ where: { userId_holidayId: { userId: person.id, holidayId: holiday.id } }, select: { id: true } }));
    seen.add(pair);
    if (existing) return { line: r.line, subject, action: "UNCHANGED", detail: holiday.name, errors: [] };
    if (!dryRun) await prisma.holidayOptIn.create({ data: { userId: person.id, holidayId: holiday.id } });
    return { line: r.line, subject, action: "CREATE", detail: holiday.name, errors: [] };
  });
  return finishTransfer("optional-holidays", dryRun, out);
}

/* ------------------------------------------------------------------ *
 * attendance (export only, the attendance CSV import format)
 * ------------------------------------------------------------------ */

export async function exportAttendance(from: string, to: string): Promise<string> {
  const rows = await prisma.attendanceRecord.findMany({
    where: { workDate: { gte: day(from), lte: day(to) } },
    include: { user: { select: { email: true } } },
    orderBy: [{ workDate: "asc" }, { punchInAt: "asc" }],
    take: 100_000
  });
  return toCsv(
    ["identifier", "date", "punch_in", "punch_out", "external_ref"],
    rows.map((a) => [a.user.email, toKey(a.workDate), a.punchInAt.toISOString(), a.punchOutAt?.toISOString() ?? "", `transfer:${a.id}`])
  );
}

/* ------------------------------------------------------------------ *
 * Entry points (controllers/data-transfer.controller.ts)
 * ------------------------------------------------------------------ */

const RANGED = new Set<TransferDataset>(["attendance", "leave-records", "wfh"]);

export async function exportDataset(actor: { id: string; role: string }, dataset: TransferDataset, range: { from: string; to: string }): Promise<{ filename: string; body: string; type: "csv" | "json" }> {
  assertTransferRole(actor);
  await assertDatasetEntitled(dataset);
  const suffix = `${range.from}-to-${range.to}`;
  const exporters: Record<TransferDataset, () => Promise<{ filename: string; body: string; type: "csv" | "json" }>> = {
    policy: async () => ({
      filename: "hr-policy.json",
      body: JSON.stringify(await exportPolicy(), null, 2),
      type: "json"
    }),
    holidays: async () => ({
      filename: "holidays.csv",
      body: await exportHolidays(),
      type: "csv"
    }),
    "leave-balances": async () => ({
      filename: "leave-balances.csv",
      body: await exportBalances(),
      type: "csv"
    }),
    "leave-records": async () => ({
      filename: `leave-records-${suffix}.csv`,
      body: await exportRecords(range.from, range.to),
      type: "csv"
    }),
    wfh: async () => ({
      filename: `work-from-home-${suffix}.csv`,
      body: await exportWfh(range.from, range.to),
      type: "csv"
    }),
    "optional-holidays": async () => ({
      filename: "optional-holidays-taken.csv",
      body: await exportOptIns(),
      type: "csv"
    }),
    attendance: async () => ({
      filename: `attendance-${suffix}.csv`,
      body: await exportAttendance(range.from, range.to),
      type: "csv"
    })
  };
  const out = await exporters[dataset]();
  await audit(actor.id, "hr.transfer_exported", "Workspace", dataset, {
    dataset,
    ...(RANGED.has(dataset) ? range : {})
  });
  return out;
}

export async function importDataset(actor: { id: string; role: string }, dataset: TransferDataset, content: string, dryRun: boolean): Promise<TransferResult> {
  assertTransferRole(actor);
  if (!IMPORTABLE.has(dataset)) throw new AppError(422, "Attendance is imported with Attendance → Integrations → Import CSV, which reads this export as it is.");
  const entitled = await assertDatasetEntitled(dataset);
  let doc: unknown;
  if (dataset === "policy") {
    try {
      doc = JSON.parse(content);
    } catch {
      throw new AppError(422, "The policy file is not valid JSON.");
    }
  }
  let result: TransferResult;
  try {
    if (dataset === "policy") result = await transferPolicy(actor.id, doc, dryRun, entitled.leaveManagementEnabled);
    else if (dataset === "holidays") result = await transferHolidays(content, dryRun);
    else if (dataset === "leave-balances") result = await transferBalances(actor.id, content, dryRun);
    else if (dataset === "leave-records") result = await transferRecords(actor.id, content, dryRun);
    else if (dataset === "wfh") result = await transferWfh(actor.id, content, dryRun);
    else result = await transferOptIns(content, dryRun);
  } catch (error) {
    // Rows before the fault may already be written: the audit trail must say an import ran and stopped.
    if (!dryRun)
      await audit(actor.id, "hr.transfer_imported", "Workspace", dataset, {
        dataset,
        aborted: true
      });
    throw error;
  }
  if (!dryRun)
    await audit(actor.id, "hr.transfer_imported", "Workspace", dataset, {
      dataset,
      counts: result.counts
    });
  return result;
}
