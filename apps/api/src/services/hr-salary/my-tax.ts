/**
 * "My tax": the person's own choice of regime, declaration, earlier employers and proofs. Whose it is, is who is signed in; nothing in a
 * request can say otherwise, and an External account has none.
 *
 * It is open while the set-up has the days for declarations, and stays open when "People can see their own results" is off: what somebody
 * declares is their own statement, and without it nobody could use the old regime. Then it shows no figure that comes from a salary.
 *
 * Every change locks the person, then their declaration, and names the version it was made from. The same request again changes nothing.
 */
import { randomUUID } from "node:crypto";
import {
  HR_SALARY_HOUSE_RENT_CLAIM,
  HR_SALARY_TAX_FIGURES_OFF,
  HR_SALARY_TAX_MOST,
  HR_SALARY_TAX_REGIME_LABELS,
  hrSalaryDeclarationSchema,
  hrSalaryProofRemoveSchema,
  hrSalaryProofSchema,
  hrSalaryTaxChoiceSchema,
  hrSalaryTaxRegimes,
  hrSalaryTaxYearSchema,
  type HrSalaryDeclarationInput,
  type HrSalaryMyTax,
  type HrSalaryTaxRegime
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_SALARY_FILE_ENTITY } from "../hr-documents/document-store.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { sendHrNotice } from "../hr-notice.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { withHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { assertEmployeeById } from "../people-visibility.service.js";
import { rupees } from "../salary-tax/engine/index.js";
import { isSalaryApprovedByProfessional, loadLegalRules, notCheckedText } from "../salary-tax/platform.js";
import { getSalarySettings, peopleWithRight } from "./access.js";
import { amountText, dayInWords, monthShift, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryState, salaryTransaction, taxYearStart, type SalaryActor, type Tx } from "./core.js";
import { openSums } from "./gather.js";
import { openStored } from "./result.js";
import { claimLabel, claimRule, currentTaxYear, isConfirmedOnly, isYearPaid, jobsOf, lastChangeDay, loadTaxDays, loadTaxRecords, offersOf, replacementOf, sealDecision, sealLine, shredProofsTx, taxRulesOf, taxYearEnd, type ClaimDetails, type EmployerDetails, type LineTable, type TaxLine, type TaxRecord, type TaxRules } from "./tax-record.js";
import { loadTaxCalendar } from "./tax-calendar.js";
import { plainAmount, yearParts } from "./tax-views.js";

const DECLARATION = "HrSalaryDeclaration";
export const MY_TAX_LINK = "/app/my-tax";
export const TAX_DESK_LINK = "/app/people/salary/declarations";

/* ---------- When it is open ---------- */

const today = () => hrToday().toISOString().slice(0, 10);
/** The rules of the year: those in force in this month, or in its last month once the year is over. */
export const rulesOfYear = async (year: string): Promise<TaxRules> => {
  const [now, end] = [today().slice(0, 7), monthShift(year, 11)];
  return taxRulesOf(await loadLegalRules(), now < end ? now : end);
};
/** Why the person can't change anything, or null. */
export async function closedReason(db: Tx, year: string, openUntil: string | null): Promise<string | null> {
  const days = await loadTaxDays(db, year);
  if (days === null) return "Your company has not opened tax declarations.";
  const now = today();
  if (now > taxYearEnd(year)) return "This tax year is over.";
  const last = [lastChangeDay(year, days), openUntil ?? ""].sort((a, b) => a.localeCompare(b)).at(-1)!;
  if (now > last) return `The last day for changes was ${dayInWords(last)}. Ask HR if something has to change.`;
  return (await isYearPaid(db, year)) ? "The last salary of this tax year is approved already." : null;
}
async function assertOpen(db: Tx, year: string, record: Pick<TaxRecord, "openUntil"> | null): Promise<void> {
  if (year !== currentTaxYear()) throw salaryState("Only the declaration of this tax year can be changed.");
  const closed = await closedReason(db, year, record?.openUntil ?? null);
  if (closed !== null) throw salaryState(closed);
}

/* ---------- The page ---------- */

const recordOf = async (db: Tx, userId: string, year: string): Promise<TaxRecord | null> => (await loadTaxRecords(db, { userId, taxYear: year }))[0] ?? null;

/** From approved months only: the same as under "My salary". */
async function figuresOf(userId: string, year: string): Promise<HrSalaryMyTax["figures"]> {
  // March can belong to either of two years, and each result says to which.
  const runs = new Map((await prisma.hrSalaryRun.findMany({ where: { month: { gte: monthShift(year, -1), lte: monthShift(year, 11) }, state: { in: ["APPROVED", "PAID"] }, calcId: { not: null } }, select: { calcId: true, month: true } })).map((r) => [r.calcId!, r.month]));
  const results = await prisma.hrSalaryResult.findMany({ where: { userId, state: "OK", erasedAt: null, calcId: { in: [...runs.keys()] } }, omit: { sumsEnc: false, inputEnc: false, resultEnc: false } });
  const rows = results.filter((r) => (openSums(r)?.taxYear ?? taxYearStart(runs.get(r.calcId)!)) === year);
  const last = [...rows].sort((a, b) => runs.get(a.calcId)!.localeCompare(runs.get(b.calcId)!)).at(-1);
  const [stored, sums] = last ? [openStored(last), openSums(last)] : [null, null];
  if (!last || stored === null || sums === null) return { months: 0, upTo: null, taxDeducted: amountText(0n), yearTax: null };
  const { earlier, previousEmployer } = stored.input.tax;
  return { months: rows.length, upTo: runs.get(last.calcId)!, taxDeducted: amountText(earlier.taxDeducted + previousEmployer.taxDeducted + sums.taxDeducted), yearTax: amountText(stored.result.yearTax.tax) };
}

export async function getMyTax(actor: SalaryActor, asked?: string): Promise<HrSalaryMyTax> {
  await assertEmployeeById(actor.id);
  const now = currentTaxYear();
  const year = asked === undefined ? now : hrSalaryTaxYearSchema.parse(asked);
  const years = (await prisma.hrSalaryDeclaration.findMany({ where: { userId: actor.id, erasedAt: null }, select: { taxYear: true } })).map((d) => d.taxYear);
  if (year !== now && !years.includes(year)) throw salaryNotFound();
  const [record, days, rules, approved, { peopleSeeOwn }] = await Promise.all([recordOf(prisma, actor.id, year), loadTaxDays(prisma, year), rulesOfYear(year), isSalaryApprovedByProfessional(), getSalarySettings()]);
  const closed = await closedReason(prisma, year, record?.openUntil ?? null);
  await salaryAudit(prisma, actor, "own_tax_viewed", DECLARATION, record?.id ?? "own", { subjectUserId: actor.id, year });
  const parts = await yearParts(prisma, year, record, days, rules);
  const openUntil = record?.openUntil ?? null;
  return {
    ...parts,
    notChecked: notCheckedText(approved),
    openUntil: closed === null && openUntil !== null && parts.lastDay !== null && openUntil > parts.lastDay ? openUntil : null,
    years: [...new Set([now, ...years])].sort((a, b) => b.localeCompare(a)),
    open: closed === null,
    closedReason: closed,
    regimes: hrSalaryTaxRegimes.filter((r) => rules[r] !== null),
    offers: offersOf(rules),
    figures: peopleSeeOwn ? await figuresOf(actor.id, year) : null,
    figuresHidden: peopleSeeOwn ? null : HR_SALARY_TAX_FIGURES_OFF
  };
}

/* ---------- Changing it ---------- */

/** Locks the person and then their year, so that two requests of theirs, an erasure and a decision come one after the other. */
async function lockYear(tx: Tx, userId: string, year: string): Promise<TaxRecord | null> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
  await assertHrUserNotErased(tx, userId);
  await tx.$queryRaw`SELECT id FROM \`HrSalaryDeclaration\` WHERE userId = ${userId} AND taxYear = ${year} FOR UPDATE`;
  return recordOf(tx, userId, year);
}
const assertSeen = (record: TaxRecord | null, seen: number) => {
  if ((record?.version ?? 0) !== seen) throw salaryChanged();
};
/** The new version of the year, made when it is the first thing in it. */
async function writeYear(tx: Tx, userId: string, year: string, record: TaxRecord | null, data: { submittedAt?: Date } = {}): Promise<string> {
  if (record !== null) {
    await tx.hrSalaryDeclaration.update({ where: { id: record.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
    return record.id;
  }
  const id = randomUUID();
  await tx.hrSalaryDeclaration.create({ data: { id, userId, taxYear: year, ...data }, select: { id: true } });
  return id;
}

/** A code the regime's approved entry doesn't name would stop the salary of the person, so it is refused here. */
function assertNamed(rules: TaxRules, regime: HrSalaryTaxRegime, codes: readonly string[]): void {
  if (rules[regime] === null) throw salaryState(`The rules of the ${HR_SALARY_TAX_REGIME_LABELS[regime].toLowerCase()} are not approved for this tax year yet.`);
  const unknown = [...new Set(codes)].filter((code) => claimRule(rules[regime], code) === null);
  if (unknown.length > 0) throw salaryState(`The approved rules of the ${HR_SALARY_TAX_REGIME_LABELS[regime].toLowerCase()} don't name: ${unknown.map((c) => claimLabel(rules, c)).join(", ")}. It can't be declared there.`);
}

export async function chooseTaxRegime(actor: SalaryActor, body: unknown): Promise<HrSalaryMyTax> {
  await assertEmployeeById(actor.id);
  const { year, seen, regime } = hrSalaryTaxChoiceSchema.parse(body);
  const rules = await rulesOfYear(year);
  await salaryTransaction(async (tx) => {
    const record = await lockYear(tx, actor.id, year);
    // The same request again.
    if (record !== null && record.chosenAt !== null && record.regime === regime) return;
    assertSeen(record, seen);
    await assertOpen(tx, year, record);
    assertNamed(rules, regime, (record?.claims ?? []).map((c) => c.details.code));
    const id = await writeYear(tx, actor.id, year, record);
    await tx.hrSalaryTaxChoice.updateMany({ where: { liveKey: id }, data: { liveKey: null } });
    await tx.hrSalaryTaxChoice.create({ data: { declarationId: id, liveKey: id, regime }, select: { id: true } });
    await salaryAudit(tx, actor, "regime_chosen", DECLARATION, id, { subjectUserId: actor.id, year, regime });
  });
  return getMyTax(actor, year);
}

type ClaimInput = HrSalaryDeclarationInput["claims"][number];
const claimDetails = ({ code, amount, note, landlord }: ClaimInput): ClaimDetails => ({ code, declared: plainAmount(amount), accepted: null, note, landlord });
const employerDetails = ({ employer, from, to, taxable, professionalTax, taxDeducted }: HrSalaryDeclarationInput["previous"][number]): EmployerDetails => ({ employer, from, to, taxable: plainAmount(taxable), professionalTax: plainAmount(professionalTax), taxDeducted: plainAmount(taxDeducted) });
/** What a decision was about. The note is only a help for whoever checks. */
const decidedPart = (d: ClaimDetails | EmployerDetails): string => ("code" in d ? JSON.stringify([d.code, d.declared, d.landlord && [d.landlord.name, d.landlord.pan, d.landlord.address]]) : JSON.stringify([d.employer, d.from, d.to, d.taxable, d.professionalTax, d.taxDeducted]));

interface Wanted<D> {
  id: string | null;
  details: D;
}
interface Made<D> {
  details: D;
  /** The decided line whose place it takes. */
  from: TaxLine<D> | null;
}
type Change<D> = { made: Array<Made<D>>; changed: Array<{ line: TaxLine<D>; details: D }>; gone: Array<TaxLine<D>>; kept: string[] };
/**
 * What the sent list changes. A line of somebody else, or one that is withdrawn, isn't known. Other figures in a line that was decided are a
 * new line, and the old one is withdrawn as it stands: an approved salary may rest on its decision and its proof.
 */
function changesOf<D extends ClaimDetails | EmployerDetails>(now: ReadonlyArray<TaxLine<D>>, wanted: ReadonlyArray<Wanted<D>>): Change<D> {
  const ids = wanted.flatMap((w) => w.id ?? []);
  if (new Set(ids).size !== ids.length || ids.some((id) => !now.some((l) => l.id === id))) throw salaryInvalid("A line of the declaration isn't there any more. Load the page again.");
  const byId = new Map(now.map((l) => [l.id, l]));
  const kept = wanted.flatMap(({ id, details }) => {
    const line = id === null ? undefined : byId.get(id);
    return line ? [{ line, details, other: decidedPart(line.details) !== decidedPart(details) }] : [];
  });
  const replaced = kept.filter((k) => k.other && k.line.decidedAt !== null);
  const changed = kept.filter((k) => !replaced.includes(k)).flatMap(({ line, details }) => {
    const next = "code" in details ? { ...details, accepted: (line.details as ClaimDetails).accepted } : details;
    return JSON.stringify(next) === JSON.stringify(line.details) ? [] : [{ line, details: next }];
  });
  return {
    made: [...replaced.map((r) => ({ details: r.details, from: r.line })), ...wanted.filter((w) => w.id === null).map((w) => ({ details: w.details, from: null }))],
    changed,
    gone: [...replaced.map((r) => r.line), ...now.filter((l) => !ids.includes(l.id))],
    kept: ids
  };
}
const nothingIn = (c: Change<never> | Change<ClaimDetails> | Change<EmployerDetails>) => c.made.length + c.changed.length + c.gone.length === 0;
/** After a double click the lines that were new have an id already: then the list says the same as what is stored. */
const saysTheSame = (now: ReadonlyArray<TaxLine<ClaimDetails | EmployerDetails>>, wanted: ReadonlyArray<Wanted<ClaimDetails | EmployerDetails>>) => {
  const texts = (all: Array<ClaimDetails | EmployerDetails>) => JSON.stringify(all.map((d) => `${decidedPart(d)}|${"code" in d ? d.note : ""}`).sort((a, b) => a.localeCompare(b)));
  return texts(now.map((l) => l.details)) === texts(wanted.map((w) => w.details));
};

/** Not more than HR has accepted, for the same thing: that needs no new decision. An amount a professional has confirmed was worked out from what was declared, so it does. */
function lowered(details: ClaimDetails, from: TaxLine<ClaimDetails> | null, rules: TaxRules): boolean {
  const accepted = from?.details.accepted ?? null;
  if (from === null || accepted === null || isConfirmedOnly(rules, details.code) || rupees(details.declared) > rupees(accepted)) return false;
  const [now, before] = [details, from.details].map((d) => decidedPart({ ...d, declared: "" }));
  return now === before;
}
async function makeClaim(tx: Tx, declarationId: string, { details, from }: Made<ClaimDetails>, rules: TaxRules): Promise<void> {
  const id = randomUUID();
  const data = { id, declarationId };
  if (from !== null && lowered(details, from, rules)) {
    const reasonEnc = from.decision && sealDecision("HrSalaryClaim", id, from.decision);
    await tx.hrSalaryClaim.create({ data: { ...data, state: "ACCEPTED", detailsEnc: sealLine("HrSalaryClaim", id, { ...details, accepted: details.declared }), reasonEnc, decidedById: from.decidedById, decidedAt: from.decidedAt }, select: { id: true } });
  } else await tx.hrSalaryClaim.create({ data: { ...data, state: "WAITING", detailsEnc: sealLine("HrSalaryClaim", id, details) }, select: { id: true } });
}
async function makeEmployer(tx: Tx, declarationId: string, { details, from }: Made<EmployerDetails>): Promise<void> {
  const id = randomUUID();
  await tx.hrSalaryPreviousIncome.create({ data: { id, declarationId, state: "WAITING", detailsEnc: sealLine("HrSalaryPreviousIncome", id, details), replacesId: from?.id ?? null }, select: { id: true } });
}
/** The same for claims and earlier employers. */
async function applyLines<D extends ClaimDetails | EmployerDetails>(tx: Tx, table: LineTable, { changed, gone }: Change<D>): Promise<void> {
  const model = (table === "HrSalaryClaim" ? tx.hrSalaryClaim : tx.hrSalaryPreviousIncome) as Tx["hrSalaryClaim"];
  for (const { line, details } of changed) await model.update({ where: { id: line.id }, data: { detailsEnc: sealLine(table, line.id, details) }, select: { id: true } });
  for (const line of gone) {
    await model.update({ where: { id: line.id }, data: { withdrawnAt: new Date() }, select: { id: true } });
    // Nobody ever relied on it. The proof of a line that was decided explains a salary that may be approved.
    if (line.decidedAt === null) await shredProofsTx(tx, { itemId: line.id });
  }
}

/** `from`: the first month whose salary can count in this tax year. */
function assertDeclared(input: HrSalaryDeclarationInput, from: string): void {
  for (const c of input.claims) {
    const rent = c.code === HR_SALARY_HOUSE_RENT_CLAIM;
    if (rent && c.landlord === null) throw salaryInvalid("For house rent, enter the landlord and the address.");
    if (!rent && c.landlord !== null) throw salaryInvalid("A landlord belongs to house rent only.");
  }
  for (const p of input.previous) if (rupees(p.taxDeducted) + rupees(p.professionalTax) > rupees(p.taxable)) throw salaryInvalid("The tax and professional tax deducted by an earlier employer can't be more than the salary there.");
  if (input.previous.some((p) => p.from < `${from}-01` || p.to > taxYearEnd(input.year))) throw salaryInvalid("Enter only the days and amounts that fall in this tax year.");
}
/**
 * Earlier employers. A decided one that is left out or changed is `leaving` and goes on counting (tax-record.ts). It isn't part of what is
 * sent; sent again as it was, it stays after all. A new line for days that such a line covers is meant to replace it, also when it was
 * entered anew: otherwise the salary there would count twice until HR has decided.
 */
function employerChanges(record: TaxRecord | null, wanted: ReadonlyArray<Wanted<EmployerDetails>>): { change: Change<EmployerDetails>; back: string[] } {
  const leaving = new Set((record?.leaving ?? []).map((l) => l.id));
  const change = changesOf<EmployerDetails>(record === null ? [] : jobsOf(record), wanted);
  if (change.made.some((m) => m.from !== null && leaving.has(m.from.id))) throw salaryInvalid("This earlier employer is to be taken out or replaced already. Change the line that takes its place, or take the wish back first.");
  const back = wanted.flatMap((w) => (w.id !== null && leaving.has(w.id) ? [w.id] : []));
  const replaced = new Set(change.made.flatMap((m) => m.from?.id ?? []));
  const made = change.made.map((m) => {
    if (m.from !== null || record === null) return m;
    const from = change.gone.find((l) => l.decidedAt !== null && !replaced.has(l.id) && m.details.from <= l.details.to && l.details.from <= m.details.to && !change.kept.some((k) => replacementOf(record, l)?.id === k)) ?? null;
    if (from !== null) replaced.add(from.id);
    return { ...m, from };
  });
  return { change: { ...change, made, gone: change.gone.filter((l) => !leaving.has(l.id)) }, back };
}
async function applyEmployers(tx: Tx, declarationId: string, { change, back }: ReturnType<typeof employerChanges>): Promise<void> {
  for (const m of change.made) await makeEmployer(tx, declarationId, m);
  await applyLines(tx, "HrSalaryPreviousIncome", change);
  // A new wish: what was said about the last one is over.
  await tx.hrSalaryPreviousIncome.updateMany({ where: { id: { in: change.gone.map((l) => l.id) } }, data: { changeReasonEnc: null } });
  await tx.hrSalaryPreviousIncome.updateMany({ where: { id: { in: back } }, data: { withdrawnAt: null } });
  await tx.hrSalaryPreviousIncome.updateMany({ where: { replacesId: { in: back } }, data: { replacesId: null } });
}
/** Always the whole declaration. */
export async function saveTaxDeclaration(actor: SalaryActor, body: unknown): Promise<HrSalaryMyTax> {
  await assertEmployeeById(actor.id);
  const input = hrSalaryDeclarationSchema.parse(body);
  const { year, seen } = input;
  assertDeclared(input, (await loadTaxCalendar()).declaredFrom(year));
  assertHrKeysReady();
  const rules = await rulesOfYear(year);
  const claims = input.claims.map((c) => ({ id: c.id, details: claimDetails(c) }));
  const previous = input.previous.map((p) => ({ id: p.id, details: employerDetails(p) }));
  await salaryTransaction(async (tx) => {
    const record = await lockYear(tx, actor.id, year);
    const now = { claims: record?.claims ?? [], previous: record?.previous ?? [] };
    if ((record?.version ?? 0) !== seen) {
      // The same request again.
      if (saysTheSame(now.claims, claims) && saysTheSame(now.previous, previous)) return;
      throw salaryChanged();
    }
    const [ofClaims, ofPrevious] = [changesOf(now.claims, claims), employerChanges(record, previous)];
    if (nothingIn(ofClaims) && nothingIn(ofPrevious.change) && ofPrevious.back.length === 0) return;
    await assertOpen(tx, year, record);
    assertNamed(rules, record?.regime ?? "NEW", claims.map((c) => c.details.code));
    const id = await writeYear(tx, actor.id, year, record, { submittedAt: new Date() });
    for (const m of ofClaims.made) await makeClaim(tx, id, m, rules);
    await applyLines(tx, "HrSalaryClaim", ofClaims);
    await applyEmployers(tx, id, ofPrevious);
    await salaryAudit(tx, actor, "declaration_saved", DECLARATION, id, { subjectUserId: actor.id, year, claims: claims.length, previous: previous.length });
  });
  return getMyTax(actor, year);
}

/* ---------- Proofs ---------- */

const lineIn = (record: TaxRecord, itemId: string): { table: LineTable; line: TaxLine<ClaimDetails | EmployerDetails> } | null => {
  const claim = record.claims.find((c) => c.id === itemId);
  if (claim) return { table: "HrSalaryClaim", line: claim };
  const job = record.previous.find((p) => p.id === itemId);
  return job ? { table: "HrSalaryPreviousIncome", line: job } : null;
};
/** Waiting lines that can be decided: they have a proof. */
export async function readyToCheck(db: Tx, record: TaxRecord): Promise<number> {
  const waiting = [...record.claims, ...record.previous].filter((l) => l.state === "WAITING").map((l) => l.id);
  if (waiting.length === 0) return 0;
  return (await db.hrSalaryProof.findMany({ where: { itemId: { in: waiting }, shreddedAt: null }, select: { itemId: true }, distinct: ["itemId"] })).length;
}
/** Neutral: neither who nor what. */
async function tellCheckers(exceptId: string): Promise<void> {
  const people = await peopleWithRight("proofs");
  for (const p of people) {
    if (sameUserId(p.id, exceptId)) continue;
    await sendHrNotice("hr.salary", p, { title: "Tax proofs wait to be checked", body: "Open the list of declarations to check them.", link: TAX_DESK_LINK, email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
  }
}

export async function addTaxProof(actor: SalaryActor, body: unknown, upload: HrSupportUpload): Promise<HrSalaryMyTax> {
  await assertEmployeeById(actor.id);
  const { year, seen, itemId } = hrSalaryProofSchema.parse(body);
  assertHrKeysReady();
  const check = async (tx: Tx) => {
    const record = await lockYear(tx, actor.id, year);
    const found = record && lineIn(record, itemId);
    if (!record || !found) throw salaryNotFound();
    assertSeen(record, seen);
    await assertOpen(tx, year, record);
    if (found.line.state === "ACCEPTED") throw salaryState("This is accepted already. Change the amount if more has to be proven.");
    if ((await tx.hrSalaryProof.count({ where: { itemId, shreddedAt: null } })) >= HR_SALARY_TAX_MOST.proofs) throw salaryState(`Up to ${HR_SALARY_TAX_MOST.proofs} files for one line.`);
    return { record, ...found };
  };
  // Refused before the file is stored, and once more with it.
  await salaryTransaction(check);
  const first = await withHrSupportFiles([upload], HR_SALARY_FILE_ENTITY, (held) =>
    salaryTransaction(async (tx) => {
      const { record, table, line } = await check(tx);
      const before = await readyToCheck(tx, record);
      await held.attachTx(tx);
      const { id, name, mime, sizeBytes, sha256, storageKey, dataKeyEnc } = held.files[0];
      await tx.hrSalaryProof.create({ data: { id, declarationId: record.id, itemId, nameEnc: sealHrText(HR_SALARY_FILE_ENTITY, id, "name", name), mime, sizeBytes, sha256, storageKey, dataKeyEnc }, select: { id: true } });
      // What was accepted before still counts until somebody decides again.
      if (line.state !== "WAITING") await ((table === "HrSalaryClaim" ? tx.hrSalaryClaim : tx.hrSalaryPreviousIncome) as Tx["hrSalaryClaim"]).update({ where: { id: itemId }, data: { state: "WAITING" }, select: { id: true } });
      await writeYear(tx, actor.id, year, record);
      await salaryAudit(tx, actor, "proof_added", DECLARATION, record.id, { subjectUserId: actor.id, year, fileId: id });
      return before === 0;
    })
  );
  if (first) runInBackground(tellCheckers(actor.id), "hr-salary notice");
  return getMyTax(actor, year);
}

/** Only while nobody has decided anything with it. */
export async function removeTaxProof(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryMyTax> {
  await assertEmployeeById(actor.id);
  const { seen } = hrSalaryProofRemoveSchema.parse(body);
  const file = await prisma.hrSalaryProof.findUnique({ where: { id }, select: { declarationId: true } });
  const owner = file && (await prisma.hrSalaryDeclaration.findUnique({ where: { id: file.declarationId }, select: { userId: true, taxYear: true } }));
  if (!owner || !sameUserId(owner.userId, actor.id)) throw salaryNotFound();
  const year = owner.taxYear;
  await salaryTransaction(async (tx) => {
    const record = await lockYear(tx, actor.id, year);
    const proof = await tx.hrSalaryProof.findUnique({ where: { id }, select: { itemId: true, shreddedAt: true } });
    if (!record || !proof) throw salaryNotFound();
    // The same request again.
    if (proof.shreddedAt !== null) return;
    assertSeen(record, seen);
    await assertOpen(tx, year, record);
    const found = lineIn(record, proof.itemId);
    if (found?.line.state !== "WAITING" || found.line.decidedAt !== null) throw salaryState("Somebody has decided with this file, so it stays.");
    await shredProofsTx(tx, { id });
    await writeYear(tx, actor.id, year, record);
    await salaryAudit(tx, actor, "proof_removed", DECLARATION, record.id, { subjectUserId: actor.id, year, fileId: id });
  });
  return getMyTax(actor, year);
}
