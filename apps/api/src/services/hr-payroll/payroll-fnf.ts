/**
 * HRMS phase 7 (plan 7 D11; spec 3.8 "the F&F hand-off"): the full and final (F&F) INPUTS file for one month's leavers.
 * DAYS ONLY: no amount, arrear or recovery is ever computed (D1); the provider settles from these inputs.
 *
 * WHO: one row per person who is a LEAVER in the month (D8: their last working day is in it), or who has an ACCEPTED or
 * COMPLETED HrExit whose last day is in it, unless that exit's F&F is already SIGNED_OFF (then the hand-off is done and
 * the person is left out, LEAVER or not). With offboarding off, no exit is read: the exit columns are blank and the
 * leavers come from D8 only.
 *
 * THE FIGURES: a LOCKED month's rows come from its snapshot; an open month is computed live WITH leavers and the HR
 * columns (this file is about leavers, so it always lists them, whatever the payroll module's state: D2's reads keep
 * working). A snapshot built without the HR columns falls back to User.lastWorkingDate for the status. A snapshot built
 * without leavers (locked before HRMS payroll was on) lacks every deactivated leaver: those are MERGED IN from a live
 * computation (a missed leaver is never settled, the worse failure), and the file ends with a Notes line saying how many
 * rows are live figures (liveLeaversNote).
 *
 * COLUMNS: employee code, name, join day, last working day; the exit type's label (never the reason or the interview:
 * plan 6 D5; neither ciphertext is selected); notice days, the policy last day and "notice short by (days)" (policy last
 * day minus last working day, 0 when not positive, blank without an exit); the encashable leave days
 * (leave-liability.service.ts#computeForecasts as of the last working day, blank with no exit encashment rule); paid
 * days and loss of pay days in the month; the F&F status label, which also says when the account is not tagged as an
 * employee (External): the line stays, because what is owed is still owed.
 *
 * Audited hr.payroll_fnf_exported { month, rows } (counts only). UTF-8 BOM, CRLF, csvCell on every cell.
 */
import { HR_EXIT_FNF_STATUS_LABELS, HR_EXIT_TYPE_LABELS, type HrExitFnfStatus, type HrExitType } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../../utils/csv.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { audit } from "../audit.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { computeForecasts, liabilityConfigOf, type LiabilityPerson } from "../leave-liability.service.js";
import { isLeaveOn } from "../leave.service.js";
import { computePayrollMonth, monthRange, personStatusOf, type PayrollRow } from "../payroll-export.service.js";
import { isEmployee } from "../people-visibility.service.js";
import { isPlanningCapabilityAllowed } from "../plan-limits.service.js";
import { formatPayrollNumber } from "./payroll-columns.js";
import { payrollMonthSource } from "./payroll-render.js";

const toKey = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

const HEADERS = [
  "Employee code",
  "Name",
  "Join date",
  "Last working day",
  "Exit type",
  "Notice days",
  "Policy last day",
  "Notice short by (days)",
  "Encashable leave days",
  "Paid days",
  "Loss of pay days",
  "F&F status"
] as const;

interface ExitFacts {
  userId: string;
  type: HrExitType;
  noticeDays: number | null;
  policyLastDay: Date | null;
  lastWorkingDate: Date | null;
  fnfStatus: HrExitFnfStatus;
}

/** The month's exits that count (D11), latest last day per person. Never the reason or the interview. */
async function exitsOf(from: string, to: string): Promise<Map<string, ExitFacts>> {
  const rows = (await prisma.hrExit.findMany({
    where: { status: { in: ["ACCEPTED", "COMPLETED"] }, lastWorkingDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    select: { userId: true, type: true, noticeDays: true, policyLastDay: true, lastWorkingDate: true, fnfStatus: true },
    orderBy: { lastWorkingDate: "asc" },
    take: 10_000
  })) as ExitFacts[];
  return new Map(rows.map((r) => [r.userId, r]));
}

const PERSON_SELECT = {
  id: true,
  name: true,
  employeeCode: true,
  timezone: true,
  createdAt: true,
  joinDate: true,
  employmentType: true,
  siteId: true,
  gender: true,
  managerId: true,
  holidayCalendarId: true,
  department: true,
  lastWorkingDate: true,
  accountType: true
} as const;

type FnfPerson = LiabilityPerson & { employeeCode: string | null; accountType?: string };

/** On the line of a leaver whose account is not tagged as an employee: they are still settled, and payroll no longer counts them. */
export const NOT_EMPLOYEE_MARK = "not tagged as an employee";

function statusCell(exit: ExitFacts | undefined, person: FnfPerson | undefined): string {
  const status = exit ? HR_EXIT_FNF_STATUS_LABELS[exit.fnfStatus] : "";
  if (!person || isEmployee(person)) return status;
  return status ? `${status} (${NOT_EMPLOYEE_MARK})` : "Not tagged as an employee";
}

/**
 * Encashable leave days per person as of their own last working day, or null for everyone when there is no exit
 * encashment rule (leave off, no cap, or the plan lacks HR policies: leave-liability.service.ts's own conditions).
 */
async function encashableOf(people: readonly FnfPerson[], lastDayOf: (id: string) => string | null, now: Date): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (people.length === 0) return out;
  const settings = await getAttendanceSettings();
  if (settings?.exitEncashmentMaxDays == null || !(await isLeaveOn())) return out;
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "hrPoliciesEnabled"))) return out;
  const cfg = liabilityConfigOf({ ...settings, leaveLiabilityEnabled: true });
  if (!cfg) return out;
  cfg.hrPolicies = true;
  const byDay = new Map<string, FnfPerson[]>();
  for (const p of people) {
    const day = lastDayOf(p.id);
    if (!day) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), p]);
  }
  for (const [asOf, group] of byDay) {
    const forecasts = await computeForecasts(group, cfg, { now, asOf });
    for (const p of group) out.set(p.id, forecasts.get(p.id)?.encashable ?? null);
  }
  return out;
}

/** Of one person. null: there is no rule for paying out leave on leaving, or nothing is known. */
export async function encashableDaysOn(userId: string, lastDay: string, now: Date = new Date()): Promise<number | null> {
  const person = await prisma.user.findUnique({ where: { id: userId }, select: PERSON_SELECT });
  return person === null ? null : ((await encashableOf([person], () => lastDay, now)).get(userId) ?? null);
}

function byCodeThenName(a: { code: string | null; name: string }, b: { code: string | null; name: string }): number {
  if (a.code !== b.code) {
    if (a.code === null) return 1;
    if (b.code === null) return -1;
    return a.code < b.code ? -1 : 1;
  }
  if (a.name === b.name) return 0;
  return a.name < b.name ? -1 : 1;
}

const num = (n: number | null | undefined) => (typeof n === "number" ? formatPayrollNumber(n) : "");

/** "Notice short by (days)": the policy last day minus the last working day, 0 when not positive; blank when unknown. */
function shortBy(policyLastDay: Date | null | undefined, lastDay: string | null): string {
  if (!policyLastDay || !lastDay) return "";
  const days = Math.round((Date.parse(`${toKey(policyLastDay)}T00:00:00Z`) - Date.parse(`${lastDay}T00:00:00Z`)) / DAY_MS);
  return String(Math.max(0, days));
}

/** The live D8 leavers a locked snapshot built without leavers lacks; none for live figures or a leavers snapshot. */
async function liveLeaversMissing(month: string, version: number | null, builtWithLeavers: boolean, rowBy: ReadonlyMap<string, PayrollRow>, now: Date): Promise<PayrollRow[]> {
  if (version === null || builtWithLeavers) return [];
  const live = (await computePayrollMonth(month, { now, leavers: true, hrColumns: true })).report;
  return live.rows.filter((r) => r.hr?.status === "LEAVER" && !rowBy.has(r.userId));
}

/** The file's note when live leavers were added to a locked month (a count only, never a name). */
export function liveLeaversNote(count: number): string {
  const who = count === 1 ? "1 leaver is not in the locked figures and was" : `${count} leavers are not in the locked figures and were`;
  return `This month was locked before leavers were listed. ${who} added from live figures: check their paid and loss of pay days.`;
}

/** D11: the F&F inputs file for one month. Reads only; audits nothing. */
export async function renderFnfCsv(month: string, now: Date = new Date()): Promise<{ filename: string; body: string; rows: number }> {
  const { from, to } = monthRange(month);
  const source = await payrollMonthSource(month, { compute: { leavers: true, hrColumns: true }, now });
  const exits = (await isHrmsModuleOn("offboarding")) ? await exitsOf(from, to) : new Map<string, ExitFacts>();
  const rowBy = new Map<string, PayrollRow>(source.report.rows.map((r) => [r.userId, r]));
  // A snapshot built without the HR columns: the status from the person's last working day as it is now.
  const bare = source.report.rows.filter((r) => !r.hr).map((r) => r.userId);
  const lastNow = bare.length
    ? new Map((await prisma.user.findMany({ where: { id: { in: bare } }, select: { id: true, lastWorkingDate: true } })).map((u) => [u.id, u.lastWorkingDate]))
    : new Map<string, Date | null>();
  const isLeaver = (r: PayrollRow) => (r.hr?.status ?? personStatusOf({ joinDate: r.joinDate, lastWorkingDate: lastNow.get(r.userId) ?? null }, from, to).status) === "LEAVER";

  const ids = new Set<string>();
  for (const r of source.report.rows) if (isLeaver(r)) ids.add(r.userId);
  // A month locked before leavers were listed (rules.leavers not on) holds no deactivated leaver at all. Missing one here
  // would leave a person unsettled, so the live D8 leavers it lacks are added, from live figures, and the file says so.
  const added = await liveLeaversMissing(month, source.version, source.report.rules.leavers === true, rowBy, now);
  for (const r of added) {
    rowBy.set(r.userId, r);
    ids.add(r.userId);
  }
  for (const [userId, x] of exits) {
    if (x.fnfStatus === "SIGNED_OFF") ids.delete(userId);
    else ids.add(userId);
  }
  const people = ids.size ? ((await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: PERSON_SELECT })) as FnfPerson[]) : [];
  const personBy = new Map(people.map((p) => [p.id, p]));
  const lastDayOf = (id: string): string | null => {
    const x = exits.get(id);
    if (x?.lastWorkingDate) return toKey(x.lastWorkingDate);
    const r = rowBy.get(id);
    if (r?.hr?.lastWorkingDate) return r.hr.lastWorkingDate;
    const p = personBy.get(id);
    return p?.lastWorkingDate ? toKey(p.lastWorkingDate) : null;
  };
  const encashable = await encashableOf(people, lastDayOf, now);

  const entries = [...ids].map((id) => {
    const r = rowBy.get(id);
    const p = personBy.get(id);
    const x = exits.get(id);
    const lastDay = lastDayOf(id);
    const join = r?.joinDate ?? (p?.joinDate ? toKey(p.joinDate) : null);
    const cells = [
      r?.employeeCode ?? p?.employeeCode ?? null,
      r?.name ?? p?.name ?? "",
      join,
      lastDay,
      x ? HR_EXIT_TYPE_LABELS[x.type] : "",
      x ? num(x.noticeDays) : "",
      x?.policyLastDay ? toKey(x.policyLastDay) : "",
      x ? shortBy(x.policyLastDay, lastDay) : "",
      num(encashable.get(id)),
      num(r?.payableDays),
      num(r?.lossOfPayDays),
      statusCell(x, p)
    ];
    return { code: (cells[0] as string | null) ?? null, name: String(cells[1]), cells };
  });
  entries.sort(byCodeThenName);
  const lines = [HEADERS.map(csvCell).join(","), ...entries.map((e) => e.cells.map(csvCell).join(","))];
  const shownLive = added.filter((r) => ids.has(r.userId)).length;
  if (shownLive > 0) lines.push("", csvCell("Notes"), csvCell(liveLeaversNote(shownLive)));
  return { filename: `payroll-${month}-fnf.csv`, body: UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL, rows: entries.length };
}

/** renderFnfCsv, audited hr.payroll_fnf_exported { month, rows } (D11, D16). */
export async function exportFnfCsv(actor: HrActor, month: string, now: Date = new Date()): Promise<{ filename: string; body: string; rows: number }> {
  const out = await renderFnfCsv(month, now);
  await audit(actor.id, "hr.payroll_fnf_exported", "PayrollReport", month, { month, rows: out.rows }, actor.ip ? { ipAddress: actor.ip } : undefined);
  return out;
}
