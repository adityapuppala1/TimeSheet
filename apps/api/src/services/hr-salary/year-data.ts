/**
 * The figures for a year's salary certificate. The last approved result of a person holds what was paid and taken before it in the tax year,
 * so the year is that result and nothing is added up a second way. The tax due is worked out again on what was really paid, with the rules
 * that are approved now: a rule put right after March shows here as a difference. Nothing is stored, paid or taken.
 */
import {
  HR_SALARY_PAGE,
  HR_SALARY_TAX_REGIME_LABELS,
  HR_SALARY_YEAR_TEXT,
  hrSalaryYearPeopleQuerySchema,
  hrSalaryYearQuerySchema,
  type HrSalaryYearFigures,
  type HrSalaryYearList,
  type HrSalaryYearPerson,
  type HrSalaryYearState,
  type HrSalaryYearView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { Explanation, firstDay, lastDay, PayrollStop, taxForYear, type AnyRuleEntry, type MonthInput, type Paise } from "../salary-tax/engine/index.js";
import { isSalaryApprovedByProfessional, legalRulesById, loadLegalRules } from "../salary-tax/platform.js";
import { requireReader } from "./access.js";
import { openSalt } from "./calculate.js";
import { amountText, dayInWords, idList, monthShift, pageOf, salaryAudit, salaryNotFound, salaryState, taxYearStart, uniqueIds, type SalaryActor } from "./core.js";
import { groupBy, openSums } from "./gather.js";
import { approvedRunsOf, NOT_WHAT_WAS_APPROVED, type ApprovedRun } from "./outputs.js";
import { openChecked } from "./result.js";
import { standingOfRuns } from "./run-views.js";
import { loadPayMonths } from "./setup.js";
import { taxCalendar, type TaxCalendar } from "./tax-calendar.js";
import { isTaxStep } from "./tax-compare.js";
import { countedTax, currentTaxYear, loadTaxRecords, taxRulesOf, type TaxRecord } from "./tax-record.js";
import { daysInWords } from "./words.js";

interface Row {
  id: string;
  userId: string;
  run: ApprovedRun;
  taxable: Paise;
  professionalTax: Paise;
  taxDeducted: Paise;
  /** The rules it was worked out with. */
  ruleIds: string[];
}
interface Year {
  year: string;
  runs: ApprovedRun[];
  /** Of each person, from the first month. */
  rows: ReadonlyMap<string, Row[]>;
  calendar: TaxCalendar;
  legal: readonly AnyRuleEntry[];
  records: ReadonlyMap<string, TaxRecord>;
  /** Months with a correction that nobody has decided, or that is accepted and not paid. */
  corrections: ReadonlyMap<string, Array<{ month: string; accepted: boolean }>>;
  /** The withdrawn ones too, of the tax on income. */
  taxRuleIds: ReadonlySet<string>;
}
type Part = MonthInput["tax"]["earlier"];
interface OfPerson {
  input: MonthInput;
  /** With this company, up to and with the last approved result. */
  here: Part;
  due: Paise | null;
  problem: string | null;
  steps: HrSalaryYearView["steps"];
  open: string[];
  rulesChanged: boolean;
}

/** `userId`: of this person only, and nobody else's is opened. */
async function loadYear(asked: string | undefined, userId?: string): Promise<Year> {
  const year = asked ?? currentTaxYear();
  // March can belong to either of two years, and each result says to which.
  const runs = await approvedRunsOf(prisma, Array.from({ length: 13 }, (_, i) => monthShift(year, i - 1)));
  const ofCalc = new Map(runs.map((r) => [r.calcId, r]));
  const stored = await prisma.hrSalaryResult.findMany({ where: { calcId: { in: runs.flatMap((r) => r.calcId ?? []) }, state: "OK", erasedAt: null, ...(userId === undefined ? {} : { userId }) }, select: { id: true, userId: true, calcId: true, ruleIds: true, sumsEnc: true } });
  const rows = new Map<string, Row[]>();
  for (const r of stored) {
    const [run, sums] = [ofCalc.get(r.calcId)!, openSums(r)];
    if (sums === null) throw salaryState(NOT_WHAT_WAS_APPROVED);
    if ((sums.taxYear ?? taxYearStart(run.month)) !== year) continue;
    const { taxable, professionalTax, taxDeducted } = sums;
    rows.set(r.userId, [...(rows.get(r.userId) ?? []), { id: r.id, userId: r.userId, run, taxable, professionalTax, taxDeducted, ruleIds: idList(r.ruleIds) }]);
  }
  for (const list of rows.values()) list.sort((a, b) => a.run.month.localeCompare(b.run.month));
  const [legal, paid] = [await loadLegalRules(), await loadPayMonths(prisma)];
  const records = await loadTaxRecords(prisma, { taxYear: year, ...(userId === undefined ? {} : { userId }) });
  const corrections = groupBy(await prisma.hrSalaryCorrection.findMany({ where: { state: { in: ["PROPOSED", "ACCEPTED"] }, forMonth: { gte: monthShift(year, -1), lte: monthShift(year, 11) }, ...(userId === undefined ? {} : { userId }) }, orderBy: [{ forMonth: "asc" }, { id: "asc" }], select: { userId: true, forMonth: true, state: true } }), (c) => c.userId);
  // Only of months that count in this year.
  const ofYear = new Map([...rows].map(([id, list]) => [id, (corrections.get(id) ?? []).filter((c) => list.some((r) => r.run.month === c.forMonth)).map((c) => ({ month: c.forMonth, accepted: c.state === "ACCEPTED" }))]));
  const used = await legalRulesById(uniqueIds([...rows.values()].flat().flatMap((r) => r.ruleIds)));
  return { year, runs, rows, calendar: taxCalendar(legal, paid), legal, records: new Map(records.map((r) => [r.userId, r])), corrections: ofYear, taxRuleIds: new Set([...used.values()].filter((r) => r.kind === "INCOME_TAX").map((r) => r.id)) };
}
/** Is there a month whose tax was worked out by a rule that is not the approved one now? */
function rulesChanged(y: Year, rows: readonly Row[]): boolean {
  return rows.some((r) => {
    const month = y.calendar.taxedIn(r.run.month);
    const now = new Set(y.legal.filter((e) => e.kind === "INCOME_TAX" && e.approval.state === "APPROVED" && e.from <= lastDay(month) && (e.to === null || e.to >= firstDay(month))).map((e) => e.id));
    return r.ruleIds.some((id) => y.taxRuleIds.has(id) && !now.has(id));
  });
}

/* ---------- One person ---------- */

const claimsText = (t: Pick<MonthInput["tax"], "claims" | "houseLoss" | "previousEmployer">) => JSON.stringify([t.claims.map((c) => `${c.code} ${c.amount}`).sort((a, b) => a.localeCompare(b)), `${t.houseLoss}`, Object.values(t.previousEmployer).map(String)]);
/** Is what HR has accepted by now what the last approved result counted? */
function declarationChanged(y: Year, userId: string, tax: MonthInput["tax"], month: string): boolean {
  const record = y.records.get(userId);
  if (!record) return tax.claims.length > 0 || tax.houseLoss > 0n || tax.previousEmployer.taxable > 0n;
  return record.regime !== tax.regime || claimsText(countedTax(record, taxRulesOf(y.legal, y.calendar.taxedIn(month)), true)) !== claimsText(tax);
}
/** `joinedOn`: of now. After the last working day of the last result it is another employment, and nothing of that is approved yet. */
function openPoints(y: Year, userId: string, input: MonthInput, joinedOn: string | null): string[] {
  const { last } = y.calendar.span(y.year);
  const left = input.lastWorkingDay !== null && input.lastWorkingDay <= lastDay(input.month);
  const back = left && joinedOn !== null && joinedOn > input.lastWorkingDay! && joinedOn <= lastDay(last) ? joinedOn : null;
  const over = back === null && (input.month >= last || left);
  const next = monthShift(input.month, 1);
  // They can have joined again in the month of the last result itself, which paid them up to their last working day.
  const from = back === null ? next : back.slice(0, 7);
  const until = from === last ? "" : ` to ${payrollMonthLabel(last)}`;
  const joinedAgain = back === null ? "" : `They joined again on ${dayInWords(back)}. `;
  const missing = `${joinedAgain}Nothing is approved for ${payrollMonthLabel(from)}${until} yet.`;
  const monthsOf = (accepted: boolean) => [...new Set((y.corrections.get(userId) ?? []).filter((c) => c.accepted === accepted).map((c) => payrollMonthLabel(c.month)))].join(", ");
  const [waiting, unpaid] = [monthsOf(false), monthsOf(true)];
  return [...(over ? [] : [missing]), ...(waiting === "" ? [] : [`A correction is not decided yet: ${waiting}.`]), ...(unpaid === "" ? [] : [`A correction is accepted and not paid yet: ${unpaid}.`]), ...(declarationChanged(y, userId, input.tax, input.month) ? ["What HR has accepted of the tax declaration is not what the last approved result counted."] : [])];
}
function dueOf(y: Year, input: MonthInput, here: Part): Pick<OfPerson, "due" | "problem" | "steps"> {
  const { tax } = input;
  const rule = taxRulesOf(y.legal, y.calendar.taxedIn(input.month))[tax.regime];
  if (rule === null) return { due: null, problem: `The rules of the ${HR_SALARY_TAX_REGIME_LABELS[tax.regime].toLowerCase()} are not approved for this tax year.`, steps: [] };
  const explain = new Explanation();
  try {
    const { claims, otherIncome, houseLoss, age, resident, previousEmployer: before } = tax;
    const due = taxForYear(rule, { salary: here.taxable + before.taxable, professionalTax: here.professionalTax + before.professionalTax, claims, otherIncome, houseLoss, age, resident }, explain).tax;
    return { due, problem: null, steps: explain.lines.filter((l) => isTaxStep(l.code)).map((l) => ({ code: l.code, label: l.label, amount: amountText(l.amount), how: daysInWords(l.how) })) };
  } catch (error) {
    if (error instanceof PayrollStop) return { due: null, problem: error.message, steps: [] };
    throw error;
  }
}
async function personsOf(y: Year, userIds: readonly string[]): Promise<Map<string, OfPerson>> {
  const lastRows = new Map(userIds.map((id) => y.rows.get(id)!.at(-1)!).map((r) => [r.id, r]));
  const salts = new Map<string, string>();
  const out = new Map<string, OfPerson>();
  const joined = new Map((await prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, joinDate: true } })).map((u) => [u.id, u.joinDate?.toISOString().slice(0, 10) ?? null]));
  const ids = [...lastRows.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    for (const stored of await prisma.hrSalaryResult.findMany({ where: { id: { in: ids.slice(i, i + 100) } }, omit: { inputEnc: false, resultEnc: false, sumsEnc: false, refusalEnc: false } })) {
      const { run, userId, ...now } = lastRows.get(stored.id)!;
      const salt = salts.get(run.id) ?? openSalt(run);
      salts.set(run.id, salt);
      const input = openChecked(stored, salt)?.input;
      if (!input) throw salaryState(NOT_WHAT_WAS_APPROVED);
      const { earlier } = input.tax;
      const here = { taxable: earlier.taxable + now.taxable, professionalTax: earlier.professionalTax + now.professionalTax, taxDeducted: earlier.taxDeducted + now.taxDeducted };
      out.set(userId, { input, here, ...dueOf(y, input, here), open: openPoints(y, userId, input, joined.get(userId) ?? null), rulesChanged: rulesChanged(y, y.rows.get(userId)!) });
    }
  }
  return out;
}
const differenceOf = ({ due, here, input: { tax } }: OfPerson): Paise | null => (due === null ? null : here.taxDeducted + tax.previousEmployer.taxDeducted + tax.otherTaxDeducted - due);
function stateOf(p: OfPerson): HrSalaryYearState {
  const difference = differenceOf(p);
  if (difference === null) return "NOT_KNOWN";
  if (difference === 0n) return "EVEN";
  return difference < 0n ? "LESS_TAKEN" : "MORE_TAKEN";
}
function figuresOf(p: OfPerson): HrSalaryYearFigures {
  const { regime, previousEmployer: before, otherTaxDeducted } = p.input.tax;
  const difference = differenceOf(p);
  return {
    state: stateOf(p),
    regime,
    salary: amountText(p.here.taxable),
    taxTaken: amountText(p.here.taxDeducted),
    earlierSalary: amountText(before.taxable),
    earlierTaxTaken: amountText(before.taxDeducted + otherTaxDeducted),
    taxDue: p.due === null ? null : amountText(p.due),
    difference: difference === null ? null : amountText(difference),
    open: p.open,
    rulesChanged: p.rulesChanged
  };
}

/* ---------- For the screens ---------- */

const HIDDEN: HrSalaryYearFigures = { state: null, regime: null, salary: null, taxTaken: null, earlierSalary: null, earlierTaxTaken: null, taxDue: null, difference: null, open: [], rulesChanged: false };
const standing = async (y: Year) => ({ year: y.year, text: HR_SALARY_YEAR_TEXT, ...standingOfRuns(y.runs, await isSalaryApprovedByProfessional()) });

export async function listSalaryYear(actor: SalaryActor, query: unknown): Promise<HrSalaryYearList> {
  await requireReader(actor);
  const { year, q, state, page: pageText } = hrSalaryYearPeopleQuerySchema.parse(query);
  const page = pageOf(pageText);
  const y = await loadYear(year);
  await recordHrRecordView(actor, { area: "salary_list", list: "YEAR_DATA", month: y.year, subjectUserId: null });
  const people = await personsOf(y, [...y.rows.keys()].filter((id) => !sameUserId(id, actor.id)));
  const counts = { EVEN: 0, LESS_TAKEN: 0, MORE_TAKEN: 0, NOT_KNOWN: 0, open: 0 };
  for (const p of people.values()) {
    counts[stateOf(p)] += 1;
    if (p.open.length > 0) counts.open += 1;
  }
  const users = new Map((await prisma.user.findMany({ where: { id: { in: [...y.rows.keys()] } }, select: { id: true, name: true, employeeCode: true } })).map((u) => [u.id, u]));
  const wanted = q?.toLowerCase() ?? "";
  const listed = [...y.rows.keys()]
    .map((userId) => ({ userId, name: users.get(userId)?.name ?? "Former user", employeeCode: users.get(userId)?.employeeCode ?? null, of: people.get(userId) }))
    .filter((p) => wanted === "" || p.name.toLowerCase().includes(wanted) || (p.employeeCode ?? "").toLowerCase().includes(wanted))
    .filter((p) => state === undefined || (p.of !== undefined && stateOf(p.of) === state))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  const items = listed.slice((page - 1) * HR_SALARY_PAGE, page * HR_SALARY_PAGE).map(({ of, ...p }): HrSalaryYearPerson => ({ ...p, own: of === undefined, ...(of === undefined ? HIDDEN : figuresOf(of)) }));
  return { ...(await standing(y)), items, total: listed.length, page, counts };
}

/** On record before it is given out. Never the reader's own: that is under "My salary". */
export async function getSalaryYearOf(actor: SalaryActor, userId: string, query: unknown): Promise<HrSalaryYearView> {
  await requireReader(actor);
  const { year } = hrSalaryYearQuerySchema.parse(query);
  if (sameUserId(userId, actor.id)) throw salaryNotFound();
  const y = await loadYear(year, userId);
  const rows = y.rows.get(userId);
  if (rows === undefined) throw salaryNotFound();
  const p = (await personsOf(y, [userId])).get(userId)!;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, employeeCode: true } });
  const pan = (await prisma.employeeProfile.findUnique({ where: { userId }, select: { panLast4: true } }))?.panLast4 ?? null;
  await salaryAudit(prisma, actor, "year_data_viewed", "HrSalaryResult", rows.at(-1)!.id, { subjectUserId: userId, year: y.year });
  const rest = (of: keyof Part): Paise => p.here[of] - rows.reduce((t, r) => t + r[of], 0n);
  const before = { salary: rest("taxable"), professionalTax: rest("professionalTax"), taxTaken: rest("taxDeducted") };
  return {
    ...(await standing({ ...y, runs: rows.map((r) => r.run) })),
    ...figuresOf(p),
    person: { id: userId, name: user?.name ?? "Former user", employeeCode: user?.employeeCode ?? null, panLast4: pan },
    months: rows.map((r) => ({ month: r.run.month, settlement: r.run.kind === "SETTLEMENT", paidOn: r.run.paidOn, salary: amountText(r.taxable), professionalTax: amountText(r.professionalTax), taxTaken: amountText(r.taxDeducted) })),
    before: Object.values(before).every((a) => a === 0n) ? null : { salary: amountText(before.salary), professionalTax: amountText(before.professionalTax), taxTaken: amountText(before.taxTaken) },
    professionalTax: amountText(p.here.professionalTax),
    earlierProfessionalTax: amountText(p.input.tax.previousEmployer.professionalTax),
    steps: p.steps,
    problem: p.problem
  };
}
