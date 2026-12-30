/**
 * What the anonymiser and Download my data do with somebody's salary. Approved results are wage records with a clock of their own: they are
 * kept to the end of the tax year of their month plus the years a super admin has set, and never shorter than the rest of the person's
 * record. While no time is set nothing is deleted. After it the amounts are destroyed; a run keeps its own numbers.
 */
import { type HrSalaryClaimState, HR_SALARY_CLAIM_STATE_LABELS, type HrSalaryBonusDecisions, HR_SALARY_TAX_REGIME_LABELS, hrRetentionUntil } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { isSalaryApprovedByProfessional } from "../salary-tax/platform.js";
import { getSalarySettings, hasRight } from "./access.js";
import { openBonusDecisions, openReplaced, sealBonusDecisions, sealReplaced } from "./bonus-facts.js";
import { amountText, dayHere, taxYearStart, uniqueIds, type SalaryActor, type Tx } from "./core.js";
import { netForPerson, openCorrection } from "./corrections-shared.js";
import { openSums } from "./gather.js";
import { loadItems } from "./items.js";
import { openStored } from "./result.js";
import { standingOfRuns } from "./run-views.js";
import { personFactsOf } from "./setup.js";
import { claimLabel, jobsOf, loadTaxRecords, openProofName, shredProofsTx, taxYearEnd } from "./tax-record.js";
import { loadTaxCalendar } from "./tax-calendar.js";
import { rulesOfYear } from "./my-tax.js";
import { labelInWords, lineLabel } from "./words.js";

const CLOSED = { in: ["APPROVED", "PAID"] };
/** The case stays open and nothing is due. The daily sweep reads the setting again. */
export const SALARY_NO_TIME_SET = "9999-12-31";
export const SALARY_KEPT_LABEL = "Salary";
export const SALARY_NO_TIME_LABEL = "Salary (kept: no time is set in Salary and tax)";

export interface SalaryEraseItem {
  rowId: string;
  /** null: with the rest of the record. */
  until: string | null;
  label: string;
}

/** Decisions of a bonus that name the person without a line of theirs: not worked out since, replaced or thrown away. */
async function namedInBonuses(db: Tx, userId: string, withLine: ReadonlySet<string>): Promise<string[]> {
  const years = await db.hrSalaryBonusYear.findMany({ where: { OR: [{ decisionsEnc: { not: null } }, { replacedEnc: { not: null } }] }, orderBy: { id: "asc" }, omit: { decisionsEnc: false, replacedEnc: false } });
  const names = (d: HrSalaryBonusDecisions | null) => d?.people.some((p) => sameUserId(p.userId, userId)) ?? false;
  return years.filter((y) => !withLine.has(y.id) && [openBonusDecisions(y), ...openReplaced(y).map((r) => r.decisions)].some(names)).map((y) => y.id);
}
export async function salaryEraseItems(db: Tx, userId: string): Promise<SalaryEraseItem[]> {
  const [results, entries, items, corrections, notes, declarations, settlements, bonuses, { keepYears }] = await Promise.all([
    db.hrSalaryResult.findMany({ where: { userId, erasedAt: null }, select: { id: true, runId: true, calcId: true } }),
    db.hrSalaryEntry.findMany({ where: { kind: "PERSON", userId }, select: { id: true } }),
    db.hrSalaryItem.findMany({ where: { userId, erasedAt: null }, select: { id: true } }),
    db.hrSalaryCorrection.findMany({ where: { userId, detailsEnc: { not: null } }, select: { id: true } }),
    db.hrSalaryNote.findMany({ where: { userId }, select: { id: true } }),
    db.hrSalaryDeclaration.findMany({ where: { userId, erasedAt: null }, select: { id: true } }),
    db.hrSalarySettlement.findMany({ where: { userId, decisionsEnc: { not: null } }, select: { id: true } }),
    db.hrSalaryBonusLine.findMany({ where: { userId, dataEnc: { not: null } }, select: { id: true, bonusId: true } }),
    getSalarySettings(db)
  ]);
  const named = await namedInBonuses(db, userId, new Set(bonuses.map((b) => b.bonusId)));
  const runs = new Map((await db.hrSalaryRun.findMany({ where: { id: { in: results.map((r) => r.runId) }, state: CLOSED }, select: { id: true, month: true } })).map((r) => [r.id, r.month]));
  const until = (month: string) => (keepYears === null ? SALARY_NO_TIME_SET : hrRetentionUntil(taxYearEnd(calendar?.yearOf(month).name ?? taxYearStart(month)), keepYears));
  // A March that belongs to the year of its payment is kept with that year. Nobody else's record waits for the platform's rules.
  const calendar = keepYears !== null && [...runs.values()].some((month) => month.endsWith("-03")) ? await loadTaxCalendar() : null;
  const label = keepYears === null ? SALARY_NO_TIME_LABEL : SALARY_KEPT_LABEL;
  const last = [...runs.values()].sort((a, b) => a.localeCompare(b)).at(-1);
  // What explains the approved months goes with the last of them. Without one there is no wage record to explain.
  const rest = last === undefined ? { until: null, label: SALARY_KEPT_LABEL } : { until: until(last), label };
  const ofRun = (runId: string) => {
    const month = runs.get(runId);
    return month === undefined ? { until: null, label: SALARY_KEPT_LABEL } : { until: until(month), label };
  };
  return [
    ...results.map((r) => ({ rowId: `result:${r.id}`, ...ofRun(r.runId) })),
    // The reasons explain the figures of the settlement and go with them.
    ...settlements.map((s) => ({ rowId: `settlement:${s.id}`, ...ofRun(s.id) })),
    ...bonuses.map((b) => ({ rowId: `bonus:${b.id}`, ...rest })),
    ...named.map((id) => ({ rowId: `named:${id}:${userId}`, ...rest })),
    ...entries.map((e) => ({ rowId: `entry:${e.id}`, ...rest })),
    ...items.map((i) => ({ rowId: `item:${i.id}`, ...rest })),
    ...corrections.map((c) => ({ rowId: `correction:${c.id}`, ...rest })),
    ...notes.map((n) => ({ rowId: `note:${n.id}`, ...rest })),
    ...declarations.map((d) => ({ rowId: `declaration:${d.id}`, ...rest }))
  ];
}

/** The line, and what was decided about the person by name in the decisions of its year. `named`: "year:person", of decisions without a line. */
async function eraseBonusTx(tx: Tx, lineIds: readonly string[], named: readonly string[]): Promise<void> {
  const withLine = await tx.hrSalaryBonusLine.findMany({ where: { id: { in: [...lineIds] } }, select: { bonusId: true, userId: true } });
  const lines = [...withLine, ...named.map((n) => ({ bonusId: n.slice(0, n.indexOf(":")), userId: n.slice(n.indexOf(":") + 1) }))];
  for (const id of uniqueIds(lines.map((l) => l.bonusId))) {
    await tx.$queryRaw`SELECT id FROM \`HrSalaryBonusYear\` WHERE id = ${id} FOR UPDATE`;
    const year = await tx.hrSalaryBonusYear.findUnique({ where: { id }, omit: { decisionsEnc: false, replacedEnc: false } });
    const decisions = year && openBonusDecisions(year);
    const gone = lines.filter((l) => l.bonusId === id).map((l) => l.userId);
    const left = decisions?.people.filter((p) => !gone.includes(p.userId));
    const replaced = year === null ? [] : openReplaced(year);
    const without = replaced.map((r) => ({ ...r, decisions: { ...r.decisions, people: r.decisions.people.filter((p) => !gone.includes(p.userId)) } }));
    const data = { sentBackReasonEnc: null, ...(replaced.length > 0 ? { replacedEnc: sealReplaced(id, without) } : {}), ...(decisions && left && left.length < decisions.people.length ? { decisionsEnc: sealBonusDecisions(id, { ...decisions, people: left }) } : {}) };
    await tx.hrSalaryBonusYear.update({ where: { id }, data, select: { id: true } });
  }
  await tx.hrSalaryBonusLine.updateMany({ where: { id: { in: [...lineIds] } }, data: { dataEnc: null } });
}

/** Every amount and text goes; ids, months and states stay, so that a run still adds up to its number of people. */
export async function eraseSalaryTx(tx: Tx, rowIds: readonly string[], now: Date): Promise<void> {
  const idsOf = (kind: string) => ({ in: rowIds.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)) });
  // The runs first and in one order, as every change of a run does: a calculation that ends holds its run and then replaces its results.
  const runs = await tx.hrSalaryResult.findMany({ where: { id: idsOf("result") }, select: { runId: true }, distinct: ["runId"] });
  for (const id of uniqueIds([...runs.map((r) => r.runId), ...idsOf("settlement").in])) await tx.$queryRaw`SELECT id FROM \`HrSalaryRun\` WHERE id = ${id} FOR UPDATE`;
  // Why a run was sent back can name the person.
  await tx.hrSalaryRun.updateMany({ where: { id: { in: runs.map((r) => r.runId) } }, data: { sentBackReasonEnc: null } });
  await tx.hrSalaryResult.updateMany({ where: { id: idsOf("result") }, data: { inputEnc: null, resultEnc: null, sumsEnc: null, refusalEnc: null, erasedAt: now } });
  await tx.hrSalarySettlement.updateMany({ where: { id: idsOf("settlement") }, data: { decisionsEnc: null } });
  await eraseBonusTx(tx, idsOf("bonus").in, idsOf("named").in);
  await tx.hrSalaryEntry.deleteMany({ where: { id: idsOf("entry") } });
  await tx.hrSalaryMovement.updateMany({ where: { itemId: idsOf("item") }, data: { amountsEnc: null } });
  await tx.hrSalaryItem.updateMany({ where: { id: idsOf("item"), state: "ACTIVE" }, data: { state: "CLOSED" } });
  await tx.hrSalaryItem.updateMany({ where: { id: idsOf("item") }, data: { detailsEnc: null, erasedAt: now, version: { increment: 1 } } });
  await tx.hrSalaryCorrection.updateMany({ where: { id: idsOf("correction"), state: { in: ["PROPOSED", "ACCEPTED"] } }, data: { state: "REJECTED", openKey: null } });
  await tx.hrSalaryCorrection.updateMany({ where: { id: idsOf("correction") }, data: { detailsEnc: null, noteEnc: null, version: { increment: 1 } } });
  await tx.hrSalaryNote.deleteMany({ where: { id: idsOf("note") } });
  // The year first: a change of the declaration or a decision that is being made ends before, and finds nothing after.
  await tx.hrSalaryDeclaration.updateMany({ where: { id: idsOf("declaration") }, data: { erasedAt: now, openUntil: null, version: { increment: 1 } } });
  const ofYear = { where: { declarationId: idsOf("declaration") } };
  await tx.hrSalaryTaxChoice.deleteMany(ofYear);
  await tx.hrSalaryClaim.updateMany({ ...ofYear, data: { detailsEnc: null, reasonEnc: null } });
  await tx.hrSalaryPreviousIncome.updateMany({ ...ofYear, data: { detailsEnc: null, reasonEnc: null, changeReasonEnc: null } });
  await shredProofsTx(tx, ofYear.where, now);
}

/* ---------- Download my data, and the file HR prepares ---------- */

export const SALARY_EXPORT_KEYS = {
  salary: ["month", "gross", "expenses", "returned", "deductions", "netPay", "paidOn", "lines", "employerCosts"],
  salaryItems: ["kind", "name", "month", "amount", "open", "instalment", "agreement"],
  salaryCorrections: ["month", "difference", "status"],
  salaryFacts: ["fromMonth", "status", "state", "taxGroup", "providentFund", "stateInsurance", "paidBefore"],
  salaryTax: ["year", "regime", "chosenOn"],
  salaryClaims: ["year", "name", "amount", "accepted", "status", "reason", "note", "landlord"],
  salaryPrevious: ["year", "employer", "from", "to", "taxable", "professionalTax", "taxDeducted", "status", "reason"],
  salaryProofs: ["year", "name", "file", "addedOn"]
} as const;
type Row = Record<string, string | null>;
export interface SalaryExport {
  note: string | null;
  sections: Record<keyof typeof SALARY_EXPORT_KEYS, Row[]>;
  /** The company has never set Salary and tax up: the file doesn't name it. Switching it off later hides nothing. */
  absent: boolean;
}
/** The same words in every file, so they say nothing about this person. */
export const SALARY_EXPORT_NOTE = "Trials, and figures that are not approved, are not part of this file.";
const NO_ACCESS = `Salary is not listed: that needs access to salary results. ${SALARY_EXPORT_NOTE}`;
const NO_TAX_ACCESS = "The tax declaration is not listed: that needs the right to check tax proofs.";
const EMPTY: SalaryExport["sections"] = { salary: [], salaryItems: [], salaryCorrections: [], salaryFacts: [], salaryTax: [], salaryClaims: [], salaryPrevious: [], salaryProofs: [] };
const KINDS: Record<string, string> = { LOAN: "Loan", RECOVERY: "Recovery", ONE_OFF: "Paid once", RETURN: "Contribution returned" };
const STATES: Record<string, string> = { ACCEPTED: "Accepted", REJECTED: "Rejected", PAID: "Paid" };
const linesText = (lines: ReadonlyArray<{ code: string; label: string; amount: bigint }>) => lines.map((l) => `${lineLabel(l.code, l.label)} ${amountText(l.amount)}`).join("; ");

type TaxSections = Pick<SalaryExport["sections"], "salaryTax" | "salaryClaims" | "salaryPrevious" | "salaryProofs">;
/** A withdrawn line keeps what was decided about it. */
const lineState = (state: HrSalaryClaimState, withdrawn: boolean): string => {
  if (!withdrawn) return HR_SALARY_CLAIM_STATE_LABELS[state];
  return state === "WAITING" ? "Withdrawn" : `${HR_SALARY_CLAIM_STATE_LABELS[state]}, withdrawn later`;
};
const taxYearInWords = (year: string) => `${year.slice(0, 4)}-${String(Number(year.slice(0, 4)) + 1).slice(2)}`;
/** Everything that is still held, withdrawn lines too. The proofs by name, as with every other file. */
async function taxSections(userId: string): Promise<TaxSections> {
  const out: TaxSections = { salaryTax: [], salaryClaims: [], salaryPrevious: [], salaryProofs: [] };
  for (const record of await loadTaxRecords(prisma, { userId })) {
    const year = taxYearInWords(record.taxYear);
    const rules = await rulesOfYear(record.taxYear);
    const [claims, previous] = [[...record.claims, ...record.withdrawn.claims], [...jobsOf(record), ...record.withdrawn.previous]];
    const withdrawn = new Set([...record.withdrawn.claims, ...record.withdrawn.previous].map((l) => l.id));
    const names = new Map([...claims.map((c): [string, string] => [c.id, claimLabel(rules, c.details.code)]), ...previous.map((p): [string, string] => [p.id, p.details.employer])]);
    out.salaryTax.push({ year, regime: HR_SALARY_TAX_REGIME_LABELS[record.regime], chosenOn: record.chosenAt && dayHere(record.chosenAt) });
    for (const { id, state, details: d, decision } of claims) out.salaryClaims.push({ year, name: names.get(id)!, amount: d.declared, accepted: d.accepted, status: lineState(state, withdrawn.has(id)), reason: decision?.reason ?? "", note: d.note, landlord: d.landlord && [d.landlord.name, d.landlord.pan, d.landlord.address].filter(Boolean).join(", ") });
    const leaving = new Set(record.leaving.map((l) => l.id));
    const jobState = (id: string, state: HrSalaryClaimState) => (leaving.has(id) ? `${HR_SALARY_CLAIM_STATE_LABELS[state]}, to be taken out or replaced` : lineState(state, withdrawn.has(id)));
    for (const { id, state, details, decision, changeRefused } of previous) out.salaryPrevious.push({ year, ...details, status: jobState(id, state), reason: [decision?.reason, changeRefused].filter(Boolean).join(" ") });
    const proofs = await prisma.hrSalaryProof.findMany({ where: { declarationId: record.id, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, itemId: true, nameEnc: true, createdAt: true } });
    out.salaryProofs.push(...proofs.map((p) => ({ year, name: names.get(p.itemId) ?? "", file: openProofName(p), addedOn: dayHere(p.createdAt) })));
  }
  return out;
}

/** Self: the person's own. HR: only for somebody who may open salary results in the app, and the tax declaration only for somebody who may check it. */
export async function salaryForExport(edition: "self" | "hr", viewer: SalaryActor, userId: string): Promise<SalaryExport> {
  if ((await prisma.hrSalaryEntry.count({ take: 1 })) === 0) return { note: null, sections: EMPTY, absent: true };
  const settings = await getSalarySettings();
  const keys = hrKeyRingConfigured();
  const tax = keys && (edition === "self" || hasRight(viewer, settings, "proofs")) ? await taxSections(userId) : {};
  if (edition === "hr" && !(["prepare", "approve", "view"] as const).some((r) => hasRight(viewer, settings, r))) return { note: NO_ACCESS, sections: { ...EMPTY, ...tax }, absent: false };
  // What somebody typed about the person (why they are no member, how a return is known) is for those who work with salary.
  const own = edition === "self" || sameUserId(viewer.id, userId);
  // The same words as in My salary, from the months in the file. What can't be read counts as not checked, but nobody is told that an approval has ended.
  const approvedNow = !own || (await isSalaryApprovedByProfessional().catch(() => null));
  const noteFor = (runs: ReadonlyArray<{ state: string; trial: boolean }>) => {
    const { notChecked, approvalEnded } = standingOfRuns(runs, approvedNow ?? false);
    return [...(own ? [notChecked, approvedNow === null ? null : approvalEnded] : []), SALARY_EXPORT_NOTE].filter((t) => t !== null).join(" ");
  };
  const whyNoMember = (reason: string) => (own ? "" : reason);
  if (!keys) return { note: noteFor([]), sections: EMPTY, absent: false };
  const [results, items, corrections, facts] = await Promise.all([
    prisma.hrSalaryResult.findMany({ where: { userId, state: "OK", erasedAt: null }, omit: { inputEnc: false, resultEnc: false, sumsEnc: false } }),
    loadItems(prisma, { userId, erasedAt: null }),
    prisma.hrSalaryCorrection.findMany({ where: { userId, state: { not: "PROPOSED" } }, omit: { detailsEnc: false }, orderBy: [{ forMonth: "asc" }, { createdAt: "asc" }] }),
    personFactsOf(prisma, userId)
  ]);
  const runs = new Map((await prisma.hrSalaryRun.findMany({ where: { calcId: { in: results.map((r) => r.calcId) }, state: CLOSED }, select: { calcId: true, month: true, paidOn: true, state: true, trial: true } })).map((r) => [r.calcId, r]));
  const salary = results.flatMap((r) => {
    const run = runs.get(r.calcId);
    const stored = run && openSums(r) ? openStored(r) : null;
    if (!run || !stored) return [];
    const { result } = stored;
    return [{ at: run.month, run, row: { month: payrollMonthLabel(run.month), gross: amountText(result.gross), expenses: amountText(result.expensesTotal), returned: amountText(result.returnedTotal), deductions: amountText(result.deductionsTotal), netPay: amountText(result.netPay), paidOn: run.paidOn, lines: linesText([...result.earnings, ...result.expenses, ...result.returned, ...result.deductions]), employerCosts: linesText(result.employerCosts) } }];
  });
  return {
    note: [noteFor(salary.map((s) => s.run)), ...(edition === "hr" && !hasRight(viewer, settings, "proofs") ? [NO_TAX_ACCESS] : [])].join(" "),
    absent: false,
    sections: {
      ...EMPTY,
      ...tax,
      salary: salary.sort((a, b) => a.at.localeCompare(b.at)).map((s) => s.row),
      salaryItems: items.map((i) => ({ kind: KINDS[i.kind], name: labelInWords(i.details.label), month: payrollMonthLabel(i.month), amount: i.details.amount, open: amountText(i.open), instalment: i.details.instalment, agreement: own && i.kind === "RETURN" ? null : labelInWords(i.details.agreement) })),
      salaryCorrections: corrections.flatMap((c) => {
        const details = openCorrection(c);
        return details === null ? [] : [{ month: payrollMonthLabel(c.forMonth), difference: amountText(netForPerson(details.diff)), status: STATES[c.state] }];
      }),
      salaryFacts: facts.map(({ fromMonth, state, values: v }) => ({
        fromMonth: payrollMonthLabel(fromMonth),
        status: state === "WAITING" ? "Waiting for approval" : "Approved",
        state: v.state,
        taxGroup: v.taxGroup,
        providentFund: v.providentFund.memberFrom === null ? `Not a member. ${whyNoMember(v.providentFund.notMemberReason)}`.trim() : `Member from ${v.providentFund.memberFrom}`,
        stateInsurance: { BY_SITE: "As the work site", YES: "Covered", NO: "Not covered" }[v.stateInsurance.covered],
        paidBefore: v.opening && `Up to ${payrollMonthLabel(v.opening.upTo)}: taxable ${v.opening.taxable}, professional tax ${v.opening.professionalTax}, tax deducted ${v.opening.taxDeducted}`
      }))
    }
  };
}
