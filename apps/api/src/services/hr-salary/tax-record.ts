/**
 * A person's tax year: the regime they chose, their claims, earlier employers and proofs, and what of it counts in one month's salary.
 *
 *   - A claim that was never decided counts as declared, until the month from which only accepted ones count. The last pay of somebody who
 *     leaves counts accepted ones only: no later month could put it right.
 *   - Once something of a kind was refused, or accepted in part, in a tax year, nothing undecided of that kind counts in it any more: not
 *     the same line entered again, not one with another amount or name. The kind of a claim is its code; all earlier employers are one kind.
 *   - Tax and professional tax deducted by an earlier employer that are more than the highest rate of the approved entry takes of the salary
 *     there don't count before they are accepted: no employer who works by the entry deducts that much.
 *   - Once a claim was decided, what was accepted counts, also while a new proof waits.
 *   - A claim the program can't work out (house rent) counts only as an amount a professional has confirmed.
 *   - Salary of an earlier employer always counts, because it raises the tax. The tax and professional tax deducted there lower it, so they
 *     follow the rule of the claims.
 *   - What HR has decided about an earlier employer counts until HR decides again. Whoever takes such a line out or sends other figures asks
 *     for that: the line is `leaving`, and the one that is to replace it counts nothing yet. Otherwise a salary HR has checked could be
 *     made to disappear.
 */
import { Prisma, type HrSalaryProof } from "@prisma/client";
import { HR_SALARY_HOUSE_LOSS_CLAIM, HR_SALARY_HOUSE_RENT_CLAIM, HR_SALARY_TAX_CHANGE_WAITS, HR_SALARY_TAX_REFUSED_BEFORE, HR_SALARY_TAX_UNLIKELY, hrSalaryTaxRegimes, type HrSalaryClaimOffer, type HrSalaryClaimState, type HrSalaryLandlord, type HrSalaryPolicyValues, type HrSalaryTaxRegime } from "@timesheet/shared";
import { HR_SALARY_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { firstDay, isAboveHighestRate, lastDay, openRuleBook, PayrollStop, rupees, type AnyRuleEntry, type Paise, type RuleBook, type RuleEntry } from "../salary-tax/engine/index.js";
import { monthShift, taxYearStart, type Tx } from "./core.js";
import { SetupBook } from "./setup.js";
import { loadTaxCalendar, type TaxCalendar } from "./tax-calendar.js";

export interface ClaimDetails {
  code: string;
  declared: string;
  /** null: never decided. "0.00": refused. */
  accepted: string | null;
  note: string;
  landlord: HrSalaryLandlord | null;
}
export interface EmployerDetails {
  employer: string;
  from: string;
  to: string;
  taxable: string;
  professionalTax: string;
  taxDeducted: string;
}
export interface Decision {
  reason: string;
  confirmedBy: string | null;
}
export interface TaxLine<D> {
  id: string;
  state: HrSalaryClaimState;
  details: D;
  decision: Decision | null;
  decidedById: string | null;
  decidedAt: Date | null;
}
export interface EmployerLine extends TaxLine<EmployerDetails> {
  replacesId: string | null;
  releasedById: string | null;
  /** Why HR didn't accept the last wish to take it out or change it. */
  changeRefused: string | null;
}
export interface TaxLines {
  claims: Array<TaxLine<ClaimDetails>>;
  previous: EmployerLine[];
}
export interface TaxRecord extends TaxLines {
  id: string;
  userId: string;
  taxYear: string;
  version: number;
  submittedAt: Date | null;
  openUntil: string | null;
  regime: HrSalaryTaxRegime;
  chosenAt: Date | null;
  /** Decided earlier employers the person wants out, or replaced. They count as decided until HR lets them go. */
  leaving: EmployerLine[];
  /** Taken out by the person, each with the state it had. They never count; what was decided about them does (`refusedKinds`). */
  withdrawn: TaxLines;
}

/** The earlier employers HR has to say yes to, or that count. */
export const jobsOf = (record: Pick<TaxRecord, "previous" | "leaving">): EmployerLine[] => [...record.previous, ...record.leaving];
/** The undecided line that is to take the place of `line`. */
export const replacementOf = (record: Pick<TaxRecord, "previous">, line: Pick<EmployerLine, "id">): EmployerLine | null => record.previous.find((p) => p.decidedAt === null && p.replacesId === line.id) ?? null;

export type LineTable = "HrSalaryClaim" | "HrSalaryPreviousIncome";
export const sealLine = (table: LineTable, id: string, details: ClaimDetails | EmployerDetails) => sealHrText(table, id, "details", JSON.stringify(details));
export const sealDecision = (table: LineTable, id: string, decision: Decision) => sealHrText(table, id, "reason", JSON.stringify(decision));
/** Why HR didn't let a checked earlier employer go. */
export const sealChange = (id: string, reason: string) => sealHrText("HrSalaryPreviousIncome", id, "change", reason);

interface LineRow {
  id: string;
  declarationId: string;
  state: string;
  detailsEnc: string | null;
  reasonEnc: string | null;
  decidedById: string | null;
  decidedAt: Date | null;
  withdrawnAt: Date | null;
}
function openLine<D>(table: LineTable, row: LineRow): Array<TaxLine<D>> {
  const text = openHrText(table, row.id, "details", row.detailsEnc);
  if (text === null) return [];
  const reason = openHrText(table, row.id, "reason", row.reasonEnc);
  return [{ id: row.id, state: row.state as HrSalaryClaimState, details: JSON.parse(text) as D, decision: reason === null ? null : (JSON.parse(reason) as Decision), decidedById: row.decidedById, decidedAt: row.decidedAt }];
}

interface EmployerRow extends LineRow {
  replacesId: string | null;
  releasedAt: Date | null;
  releasedById: string | null;
  changeReasonEnc: string | null;
}
const openEmployer = (row: EmployerRow): EmployerLine[] =>
  openLine<EmployerDetails>("HrSalaryPreviousIncome", row).map((l) => ({ ...l, replacesId: row.replacesId, releasedById: row.releasedById, changeRefused: openHrText("HrSalaryPreviousIncome", row.id, "change", row.changeReasonEnc) }));
/** Not let go by HR. */
const isLeaving = (row: EmployerRow): boolean => row.withdrawnAt !== null && row.decidedAt !== null && row.releasedAt === null;

const LINES = { omit: { detailsEnc: false, reasonEnc: false }, orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] };
/** Without erased ones. */
export async function loadTaxRecords(db: Tx, where: Prisma.HrSalaryDeclarationWhereInput): Promise<TaxRecord[]> {
  const rows = await db.hrSalaryDeclaration.findMany({ where: { AND: [where, { erasedAt: null }] }, orderBy: [{ taxYear: "asc" }, { id: "asc" }] });
  if (rows.length === 0) return [];
  const of = { declarationId: { in: rows.map((r) => r.id) } };
  // One after the other: this also runs inside a transaction.
  const choices = new Map((await db.hrSalaryTaxChoice.findMany({ where: { ...of, liveKey: { not: null } } })).map((c) => [c.declarationId, c]));
  const claims = await db.hrSalaryClaim.findMany({ where: of, ...LINES });
  const previous = await db.hrSalaryPreviousIncome.findMany({ where: of, orderBy: LINES.orderBy, omit: { ...LINES.omit, changeReasonEnc: false } });
  const byRecord = <T extends { declarationId: string }>(all: readonly T[]) => {
    const out = new Map<string, T[]>();
    for (const l of all) out.set(l.declarationId, [...(out.get(l.declarationId) ?? []), l]);
    return out;
  };
  const [claimsOf, previousOf] = [byRecord(claims), byRecord(previous)];
  const claimsIn = (id: string, wanted: (row: LineRow) => boolean) => (claimsOf.get(id) ?? []).filter(wanted).flatMap((c) => openLine<ClaimDetails>("HrSalaryClaim", c));
  const jobsIn = (id: string, wanted: (row: EmployerRow) => boolean) => (previousOf.get(id) ?? []).filter(wanted).flatMap(openEmployer);
  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    taxYear: r.taxYear,
    version: r.version,
    submittedAt: r.submittedAt,
    openUntil: r.openUntil,
    regime: (choices.get(r.id)?.regime ?? "NEW") as HrSalaryTaxRegime,
    chosenAt: choices.get(r.id)?.chosenAt ?? null,
    claims: claimsIn(r.id, (row) => row.withdrawnAt === null),
    previous: jobsIn(r.id, (row) => row.withdrawnAt === null),
    leaving: jobsIn(r.id, isLeaving),
    withdrawn: { claims: claimsIn(r.id, (row) => row.withdrawnAt !== null), previous: jobsIn(r.id, (row) => row.withdrawnAt !== null && !isLeaving(row)) }
  }));
}

/* ---------- Days ---------- */

export const currentTaxYear = (): string => taxYearStart(hrToday().toISOString().slice(0, 7));
export const taxYearEnd = (year: string): string => `${Number(year.slice(0, 4)) + 1}-03-31`;
const calendarYear = (year: string, month: string) => Number(year.slice(0, 4)) + (month < "04" ? 1 : 0);

export type TaxDays = HrSalaryPolicyValues<"TAX_DECLARATIONS">;
/** The approved entry for the days of this tax year. null: declarations are not open in this workspace. */
export async function loadTaxDays(db: Tx, year: string): Promise<TaxDays | null> {
  const now = hrToday().toISOString().slice(0, 7);
  const end = monthShift(year, 11);
  const month = [year, now < end ? now : end].sort((a, b) => a.localeCompare(b)).at(-1)!;
  const rows = await db.hrSalaryEntry.findMany({ where: { kind: "POLICY", subject: "TAX_DECLARATIONS", state: "APPROVED" } });
  return new SetupBook(rows, month).policy("TAX_DECLARATIONS");
}
export const lastChangeDay = (year: string, days: TaxDays): string => `${calendarYear(year, days.lastChangeDay.slice(0, 2))}-${days.lastChangeDay}`;
export const provenFromMonth = (year: string, days: TaxDays): string => `${calendarYear(year, days.provenFrom)}-${days.provenFrom}`;
/** Always in the last month of the tax year: no later one could put it right. */
export function onlyProvenIn(month: string, days: TaxDays, calendar: TaxCalendar): boolean {
  const { name, last } = calendar.yearOf(month);
  const [now, from] = [month > name ? month : name, provenFromMonth(name, days)];
  return now >= from || month >= last;
}

/** After the last salary of the year is approved, nothing here can change a pay any more. */
export const isYearPaid = async (db: Tx, year: string): Promise<boolean> => (await db.hrSalaryRun.count({ where: { kind: "MONTH", month: { gte: (await loadTaxCalendar(db)).span(year).last }, state: { in: ["APPROVED", "PAID"] } } })) > 0;

/* ---------- What the approved entries say ---------- */

export type TaxRule = RuleEntry<"INCOME_TAX">;
/** null: no single approved entry holds for all of this month. */
export function taxRuleOf(book: RuleBook, regime: HrSalaryTaxRegime, month: string): TaxRule | null {
  try {
    return book.one("INCOME_TAX", `IN/${regime}`, firstDay(month), lastDay(month));
  } catch (error) {
    if (error instanceof PayrollStop) return null;
    throw error;
  }
}
export type TaxRules = Record<HrSalaryTaxRegime, TaxRule | null>;
export function taxRulesOf(legal: readonly AnyRuleEntry[], month: string): TaxRules {
  try {
    const book = openRuleBook(legal.filter((e) => e.kind === "INCOME_TAX"));
    return { NEW: taxRuleOf(book, "NEW", month), OLD: taxRuleOf(book, "OLD", month) };
  } catch (error) {
    if (error instanceof PayrollStop) return { NEW: null, OLD: null };
    throw error;
  }
}

const inWords = (code: string) => `${code.charAt(0)}${code.slice(1).toLowerCase().replaceAll("_", " ")}`;
const namedIn = (rule: TaxRule | null, code: string) => rule?.values.claims.find((c) => c.code === code) ?? null;
/** What one regime's entry says about a claim. null: nothing, so it can't be used there. */
export function claimRule(rule: TaxRule | null, code: string): { allowed: boolean; limit: string | null } | null {
  if (rule === null) return null;
  if (code === HR_SALARY_HOUSE_LOSS_CLAIM) return { allowed: rule.values.houseLossAllowed, limit: rule.values.houseLossLimit };
  const named = namedIn(rule, code);
  return named && { allowed: named.allowed, limit: named.limit };
}
export const claimLabel = (rules: TaxRules, code: string): string => {
  if (code === HR_SALARY_HOUSE_LOSS_CLAIM) return "Loss from a house";
  return hrSalaryTaxRegimes.map((r) => namedIn(rules[r], code)?.label).find((l) => l !== undefined) ?? inWords(code);
};
export const isConfirmedOnly = (rules: TaxRules, code: string): boolean => code === HR_SALARY_HOUSE_RENT_CLAIM || hrSalaryTaxRegimes.some((r) => namedIn(rules[r], code)?.confirmedOnly === true);
export function offersOf(rules: TaxRules): HrSalaryClaimOffer[] {
  const codes = new Set(hrSalaryTaxRegimes.flatMap((r) => rules[r]?.values.claims.map((c) => c.code) ?? []));
  if (hrSalaryTaxRegimes.some((r) => rules[r]?.values.houseLossAllowed)) codes.add(HR_SALARY_HOUSE_LOSS_CLAIM);
  return [...codes].map((code) => ({ code, label: claimLabel(rules, code), confirmedOnly: isConfirmedOnly(rules, code), regimes: { NEW: claimRule(rules.NEW, code), OLD: claimRule(rules.OLD, code) } }));
}

/* ---------- What counts in a month ---------- */

export interface CountedTax {
  /** By code: the calculation holds each to the limit of its entry. */
  claims: Array<{ code: string; label: string; amount: Paise }>;
  houseLoss: Paise;
  previousEmployer: { taxable: Paise; professionalTax: Paise; taxDeducted: Paise };
  /** Something was declared that the regime allows, and that doesn't count because nobody has accepted it. */
  held: boolean;
  /** Something counts that nobody has checked: a claim, or an earlier employer. The salary there counts always, and one that is stated too low lowers the tax. */
  unchecked: boolean;
  /** Whoever accepted something that counts, or that a checked earlier employer goes. */
  hands: string[];
}
const least = (a: Paise, b: Paise): Paise => (a < b ? a : b);
const EMPLOYER = "earlier employer";
const lessAccepted = (d: ClaimDetails) => d.accepted !== null && rupees(d.accepted) < rupees(d.declared);
type Declared = Pick<TaxRecord, "claims" | "previous" | "leaving" | "withdrawn">;
/** The kinds of which something was refused, or accepted in part only, in this tax year. Also when the line was taken out since. */
function refusedKinds(record: Declared): ReadonlySet<string> {
  const [claims, previous] = [[...record.claims, ...record.withdrawn.claims], [...jobsOf(record), ...record.withdrawn.previous]];
  // A refused line with a new proof waits again, and still has the day of its decision.
  return new Set([...claims.filter((c) => lessAccepted(c.details)).map((c) => c.details.code), ...(previous.some((p) => p.decidedAt !== null && p.state !== "ACCEPTED") ? [EMPLOYER] : [])]);
}
/** Is the tax there out of proportion to the salary? Without an approved entry nobody can say, so it waits. */
const isUnlikely = (d: EmployerDetails, rule: TaxRule | null): boolean => {
  const taken = rupees(d.taxDeducted) + rupees(d.professionalTax);
  return taken > 0n && (rule === null || isAboveHighestRate(rule, taken, rupees(d.taxable)));
};
/** Undecided lines whose place is still taken: the line HR has decided counts, and these count nothing, not even their salary. */
const replacing = (record: Pick<TaxRecord, "previous" | "leaving">): EmployerLine[] => record.leaving.flatMap((l) => record.previous.filter((p) => p.decidedAt === null && p.replacesId === l.id));
/** Why an undecided line can't count before a decision, whatever the month: by its id, in the words for the screen. */
export function waitingWhy(record: Declared & { regime: HrSalaryTaxRegime }, rules: TaxRules): ReadonlyMap<string, string> {
  const refused = refusedKinds(record);
  const why = (id: string, text: string | null): Array<[string, string]> => (text === null ? [] : [[id, text]]);
  const unsure = (d: EmployerDetails) => (isUnlikely(d, rules[record.regime]) ? HR_SALARY_TAX_UNLIKELY : null);
  return new Map([
    ...record.claims.filter((c) => c.details.accepted === null && refused.has(c.details.code)).map((c): [string, string] => [c.id, HR_SALARY_TAX_REFUSED_BEFORE]),
    ...record.previous.filter((p) => p.state === "WAITING" && p.decidedAt === null).flatMap((p) => why(p.id, refused.has(EMPLOYER) ? HR_SALARY_TAX_REFUSED_BEFORE : unsure(p.details))),
    // Last, so that it is the sentence of a line that is to replace another.
    ...replacing(record).map((p): [string, string] => [p.id, HR_SALARY_TAX_CHANGE_WAITS])
  ]);
}
type Counted = Pick<CountedTax, "held" | "unchecked"> & { amount: Paise; hand: string | null };
/** One claim: what counts of it, whether it is held back, and whose decision it rests on. `waits`: not before it is decided. */
function countedClaim(claim: TaxRecord["claims"][number], regime: HrSalaryTaxRegime, rules: TaxRules, waitsForDecision: boolean): Counted {
  const { code, declared, accepted } = claim.details;
  // A claim this regime doesn't allow changes nothing, accepted or not.
  const matters = claimRule(rules[regime], code)?.allowed !== false;
  if (accepted !== null) {
    const amount = least(rupees(accepted), rupees(declared));
    return { amount, held: false, unchecked: false, hand: amount > 0n && matters ? claim.decidedById : null };
  }
  const waits = waitsForDecision || isConfirmedOnly(rules, code);
  return { amount: waits ? 0n : rupees(declared), held: waits && matters, unchecked: !waits && matters, hand: null };
}
/** Whether the tax and professional tax deducted by an earlier employer count. A new proof after a refusal doesn't undo the refusal: that takes a decision. */
function countedEmployer(job: TaxRecord["previous"][number], waits: boolean): { deducted: boolean; held: boolean; unchecked: boolean; hand: string | null } {
  if (job.state === "ACCEPTED") return { deducted: true, held: false, unchecked: false, hand: job.decidedById };
  const undecided = job.state === "WAITING" && job.decidedAt === null;
  return { deducted: undecided && !waits, held: undecided && waits, unchecked: undecided, hand: null };
}
export function countedTax(record: Declared & Pick<TaxRecord, "regime">, rules: TaxRules, onlyProven: boolean): CountedTax {
  const amounts = new Map<string, Paise>();
  const previousEmployer = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
  const waiting = waitingWhy(record, rules);
  const claims = record.claims.map((c) => ({ code: c.details.code, ...countedClaim(c, record.regime, rules, onlyProven || waiting.has(c.id)) }));
  for (const { code, amount } of claims) if (amount > 0n) amounts.set(code, (amounts.get(code) ?? 0n) + amount);
  const later = replacing(record);
  const jobs = jobsOf(record).filter((job) => !later.includes(job)).map((job) => ({ details: job.details, ...countedEmployer(job, onlyProven || waiting.has(job.id)) }));
  for (const { details, deducted } of jobs) {
    previousEmployer.taxable += rupees(details.taxable);
    if (!deducted) continue;
    previousEmployer.professionalTax += rupees(details.professionalTax);
    previousEmployer.taxDeducted += rupees(details.taxDeducted);
  }
  const houseLoss = amounts.get(HR_SALARY_HOUSE_LOSS_CLAIM) ?? 0n;
  amounts.delete(HR_SALARY_HOUSE_LOSS_CLAIM);
  return {
    claims: [...amounts].map(([code, amount]) => ({ code, label: claimLabel(rules, code), amount })),
    houseLoss,
    previousEmployer,
    held: later.length > 0 || [...claims, ...jobs].some((l) => l.held),
    unchecked: [...claims, ...jobs].some((l) => l.unchecked),
    hands: [...new Set([...[...claims, ...jobs].flatMap((l) => l.hand ?? []), ...record.withdrawn.previous.flatMap((p) => p.releasedById ?? [])])]
  };
}

/* ---------- Files ---------- */

/** Unreadable at once; the worker removes the bytes. */
export const shredProofsTx = (tx: Tx, where: Prisma.HrSalaryProofWhereInput, now: Date = new Date()) =>
  tx.hrSalaryProof.updateMany({ where: { AND: [where, { shreddedAt: null }] }, data: { nameEnc: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });
export const openProofName = (row: Pick<HrSalaryProof, "id"> & { nameEnc: string | null }): string => openHrText(HR_SALARY_FILE_ENTITY, row.id, "name", row.nameEnc) ?? "file";
