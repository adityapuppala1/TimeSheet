/**
 * Where tax declarations and their proofs are checked. The right hr:salary:proofs opens this and nothing else: no run, no result, no agreed
 * pay. It is apart from preparing a run, nobody sees or decides their own here, and whoever accepted something a run uses can't approve
 * that run (gather.ts puts them among its hands). Every opening is on record before it is answered.
 */
import { randomUUID } from "node:crypto";
import { HR_SALARY_PAGE, hrSalaryDeclarationDecideSchema, hrSalaryDeclarationOpenSchema, hrSalaryDeclarationsQuerySchema, type HrSalaryClaimState, type HrSalaryDeclarationDecision, type HrSalaryDeclarationList, type HrSalaryDeclarationView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { sendHrNotice } from "../hr-notice.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { rupees } from "../salary-tax/engine/index.js";
import { isSalaryApprovedByProfessional, notCheckedText } from "../salary-tax/platform.js";
import { requireRight } from "./access.js";
import { amountText, dayInWords, pageOf, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, type SalaryActor, type Tx } from "./core.js";
import { MY_TAX_LINK, rulesOfYear } from "./my-tax.js";
import { nextSalaryMonth } from "./setup.js";
import { loadTaxCalendar } from "./tax-calendar.js";
import { countedTax, currentTaxYear, isConfirmedOnly, isYearPaid, jobsOf, lastChangeDay, loadTaxDays, loadTaxRecords, onlyProvenIn, provenFromMonth, replacementOf, sealChange, sealDecision, sealLine, taxYearEnd, type ClaimDetails, type Decision, type EmployerLine, type TaxDays, type TaxRecord, type TaxRules } from "./tax-record.js";
import { plainAmount, yearParts } from "./tax-views.js";

const DECLARATION = "HrSalaryDeclaration";
const YEAR_PAID = "The last salary of this tax year is approved. What is still open belongs in the person's own tax return.";

/* ---------- Reading ---------- */

interface Waiting {
  waiting: number;
  withProof: number;
  /** HR has to say whether a checked earlier employer goes. */
  changeWaits: boolean;
}
const NONE: Waiting = { waiting: 0, withProof: 0, changeWaits: false };
/** By declaration. Nothing is opened: states and ids are enough. */
async function waitingOf(ids: readonly string[]): Promise<Map<string, Waiting>> {
  const where = { declarationId: { in: [...ids] }, state: "WAITING", withdrawnAt: null };
  const select = { id: true, declarationId: true } as const;
  const lines = (await Promise.all([prisma.hrSalaryClaim.findMany({ where, select }), prisma.hrSalaryPreviousIncome.findMany({ where, select })])).flat();
  const proven = new Set((await prisma.hrSalaryProof.findMany({ where: { declarationId: { in: [...ids] }, shreddedAt: null }, select: { itemId: true }, distinct: ["itemId"] })).map((p) => p.itemId));
  // One wish is one thing to decide: a line that replaces another is among `lines` already.
  const leaving = await prisma.hrSalaryPreviousIncome.findMany({ where: { declarationId: { in: [...ids] }, withdrawnAt: { not: null }, decidedAt: { not: null }, releasedAt: null }, select });
  const replaced = new Set((await prisma.hrSalaryPreviousIncome.findMany({ where: { ...where, decidedAt: null, replacesId: { in: leaving.map((l) => l.id) } }, select: { replacesId: true } })).map((l) => l.replacesId));
  const out = new Map<string, Waiting>();
  for (const l of leaving) {
    const now = out.get(l.declarationId) ?? NONE;
    out.set(l.declarationId, { ...now, waiting: now.waiting + (replaced.has(l.id) ? 0 : 1), changeWaits: true });
  }
  for (const l of lines) {
    const now = out.get(l.declarationId) ?? NONE;
    out.set(l.declarationId, { ...now, waiting: now.waiting + 1, withProof: now.withProof + (proven.has(l.id) ? 1 : 0) });
  }
  return out;
}
/** Those of which something counts in the next salary that nobody has checked. Only for the people on the page: this opens what they declared. */
async function uncheckedOf(year: string, ids: readonly string[], days: TaxDays | null): Promise<ReadonlySet<string>> {
  const { first, last } = (await loadTaxCalendar()).span(year);
  const next = await nextSalaryMonth();
  const month = next > first ? next : first;
  if (ids.length === 0 || days === null || month > last || (await isYearPaid(prisma, year))) return new Set();
  const [records, rules, calendar] = [await loadTaxRecords(prisma, { id: { in: [...ids] } }), await rulesOfYear(year), await loadTaxCalendar()];
  return new Set(records.filter((r) => countedTax(r, rules, onlyProvenIn(month, days, calendar)).unchecked).map((r) => r.id));
}
/** The tax years to choose from: those with a declaration the reader may open, and the present one. */
async function yearsFor(reader: string): Promise<string[]> {
  const found = await prisma.hrSalaryDeclaration.findMany({ where: { erasedAt: null, userId: { not: reader } }, select: { taxYear: true }, distinct: ["taxYear"] });
  return [...new Set([currentTaxYear(), ...found.map((d) => d.taxYear)])].sort((a, b) => b.localeCompare(a));
}
/** Of one tax year, by name. Never the reader's own, and no amount. */
export async function listTaxDeclarations(actor: SalaryActor, query: unknown): Promise<HrSalaryDeclarationList> {
  await requireRight(actor, "proofs");
  const { year = currentTaxYear(), all, q, page: pageText } = hrSalaryDeclarationsQuerySchema.parse(query);
  const page = pageOf(pageText);
  await recordHrRecordView(actor, { area: "salary_list", list: "TAX_DECLARATIONS", month: null, subjectUserId: null });
  const days = await loadTaxDays(prisma, year);
  const rows = await prisma.hrSalaryDeclaration.findMany({ where: { taxYear: year, erasedAt: null, userId: { not: actor.id } }, select: { id: true, userId: true, submittedAt: true } });
  const waiting = await waitingOf(rows.map((r) => r.id));
  const users = new Map((await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, employeeCode: true } })).map((u) => [u.id, u]));
  const wanted = q?.toLowerCase() ?? "";
  const listed = rows
    .map((r) => ({ ...r, name: users.get(r.userId)?.name ?? "Former user", employeeCode: users.get(r.userId)?.employeeCode ?? null, counts: waiting.get(r.id) ?? NONE }))
    .filter((r) => (all === "1" || r.counts.waiting > 0) && (wanted === "" || r.name.toLowerCase().includes(wanted) || (r.employeeCode ?? "").toLowerCase().includes(wanted)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const shown = listed.slice((page - 1) * HR_SALARY_PAGE, page * HR_SALARY_PAGE);
  const people = await loadHrOrgPeople(prisma, shown.map((r) => r.userId));
  const unchecked = await uncheckedOf(year, shown.map((r) => r.id), days);
  return {
    year,
    years: await yearsFor(actor.id),
    lastDay: days && lastChangeDay(year, days),
    provenFrom: days && provenFromMonth(year, days),
    items: shown.map((r) => ({ id: r.id, person: hrOrgPersonOf(people, r.userId), employeeCode: r.employeeCode, waiting: r.counts.waiting, waitingWithProof: r.counts.withProof, changeWaits: r.counts.changeWaits, countsUnchecked: unchecked.has(r.id), submittedAt: r.submittedAt?.toISOString() ?? null })),
    total: listed.length,
    page
  };
}

async function viewOf(record: TaxRecord): Promise<HrSalaryDeclarationView> {
  const { taxYear: year } = record;
  const [days, rules, people, paid, approved] = await Promise.all([loadTaxDays(prisma, year), rulesOfYear(year), loadHrOrgPeople(prisma, [record.userId]), isYearPaid(prisma, year), isSalaryApprovedByProfessional()]);
  return { ...(await yearParts(prisma, year, record, days, rules)), id: record.id, notChecked: notCheckedText(approved), person: hrOrgPersonOf(people, record.userId), openUntil: record.openUntil, submittedAt: record.submittedAt?.toISOString() ?? null, can: { decide: !paid }, closedReason: paid ? YEAR_PAID : null };
}
/** Every answer that holds what somebody declared is on record first, also after a decision and when the same request comes again. */
async function shown(actor: SalaryActor, id: string): Promise<HrSalaryDeclarationView> {
  const record = await byId(prisma, id);
  await salaryAudit(prisma, actor, "declaration_viewed", DECLARATION, id, { subjectUserId: record.userId, year: record.taxYear });
  return viewOf(record);
}
const byId = async (db: Tx, id: string): Promise<TaxRecord> => {
  const [record] = await loadTaxRecords(db, { id });
  if (record?.id !== id) throw salaryNotFound();
  return record;
};
export async function getTaxDeclaration(actor: SalaryActor, id: string): Promise<HrSalaryDeclarationView> {
  await requireRight(actor, "proofs");
  const record = await byId(prisma, id);
  if (sameUserId(record.userId, actor.id)) throw salaryNotFound();
  return shown(actor, id);
}

/* ---------- Deciding ---------- */

interface Outcome {
  state: HrSalaryClaimState;
  /** Of a claim. */
  accepted: string;
  decision: Decision;
}
function outcomeOf(input: HrSalaryDeclarationDecision, declared: string | null): Outcome {
  const decision = { reason: "reason" in input ? input.reason : "", confirmedBy: input.decision === "CONFIRM" ? input.confirmedBy : null };
  if (input.decision === "REFUSE") return { state: "REFUSED", accepted: amountText(0n), decision };
  if (input.decision === "ACCEPT" || declared === null) return { state: "ACCEPTED", accepted: declared ?? amountText(0n), decision };
  const amount = plainAmount(input.amount);
  if (rupees(amount) > rupees(declared)) throw salaryInvalid("More than was declared can't be accepted.");
  if (input.decision === "PART" && rupees(amount) === rupees(declared)) throw salaryInvalid("This is all of it. Accept it, or enter less.");
  return { state: input.decision === "PART" ? "PARTLY" : "ACCEPTED", accepted: amount, decision };
}
function assertFits(input: HrSalaryDeclarationDecision, claim: ClaimDetails | null, rules: TaxRules): void {
  if (claim === null) {
    if (input.decision === "PART" || input.decision === "CONFIRM") throw salaryInvalid("The figures of an earlier employer are accepted as they are, or refused with a reason.");
    return;
  }
  const confirmed = isConfirmedOnly(rules, claim.code);
  if (confirmed && (input.decision === "ACCEPT" || input.decision === "PART")) throw salaryState("The program can't work this claim out. Enter the amount a payroll professional has confirmed, and who it was.");
  if (!confirmed && input.decision === "CONFIRM") throw salaryInvalid("This claim is accepted as declared, in part or not at all.");
}

/** An earlier employer the person wants out: ACCEPT lets it go, REFUSE keeps it as it was decided. */
async function decideLeaving(tx: Tx, actor: SalaryActor, record: TaxRecord, line: EmployerLine, input: HrSalaryDeclarationDecision): Promise<void> {
  if (replacementOf(record, line) !== null) throw salaryState("Other figures of this employer wait. Decide about those: when they are accepted, they take its place.");
  const data = input.decision === "REFUSE" ? { withdrawnAt: null, changeReasonEnc: sealChange(line.id, input.reason) } : { releasedAt: new Date(), releasedById: actor.id };
  await tx.hrSalaryPreviousIncome.update({ where: { id: line.id }, data, select: { id: true } });
}
/** The figures that were to replace a checked line are decided: the one or the other goes. */
async function settleReplaced(tx: Tx, actor: SalaryActor, record: TaxRecord, line: EmployerLine, next: Outcome): Promise<void> {
  const before = record.leaving.find((l) => l.id === line.replacesId);
  if (!before || line.decidedAt !== null) return;
  const now = new Date();
  if (next.state === "ACCEPTED") {
    await tx.hrSalaryPreviousIncome.update({ where: { id: before.id }, data: { releasedAt: now, releasedById: actor.id }, select: { id: true } });
    return;
  }
  await tx.hrSalaryPreviousIncome.update({ where: { id: line.id }, data: { withdrawnAt: now, releasedAt: now }, select: { id: true } });
  await tx.hrSalaryPreviousIncome.update({ where: { id: before.id }, data: { withdrawnAt: null, changeReasonEnc: sealChange(before.id, next.decision.reason) }, select: { id: true } });
}

async function decideLine(tx: Tx, actor: SalaryActor, record: TaxRecord, { claim, job }: { claim: TaxRecord["claims"][number] | null; job: EmployerLine | null }, next: Outcome): Promise<void> {
  const itemId = claim?.id ?? job?.id ?? "";
  if (next.state !== "REFUSED" && (await tx.hrSalaryProof.count({ where: { itemId, shreddedAt: null } })) === 0) throw salaryState("There is no proof. Only something that is proven can be accepted.");
  const decided = { state: next.state, decidedById: actor.id, decidedAt: new Date() };
  if (claim) await tx.hrSalaryClaim.update({ where: { id: itemId }, data: { ...decided, detailsEnc: sealLine("HrSalaryClaim", itemId, { ...claim.details, accepted: next.accepted }), reasonEnc: sealDecision("HrSalaryClaim", itemId, next.decision) }, select: { id: true } });
  if (job) {
    await tx.hrSalaryPreviousIncome.update({ where: { id: itemId }, data: { ...decided, reasonEnc: sealDecision("HrSalaryPreviousIncome", itemId, next.decision) }, select: { id: true } });
    await settleReplaced(tx, actor, record, job, next);
  }
}
/** The same request again about such a wish: after it the line is gone, or stays with the reason. */
function wishDecided(record: TaxRecord, job: EmployerLine | null, input: HrSalaryDeclarationDecision, actorId: string): boolean {
  if (input.decision === "REFUSE" && job?.changeRefused === input.reason) return true;
  const gone = record.withdrawn.previous.find((p) => p.id === input.itemId);
  return input.decision === "REFUSE" ? gone?.state === "REFUSED" && gone.decidedById === actorId : gone?.releasedById === actorId;
}

export async function decideTaxDeclaration(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryDeclarationView> {
  await requireRight(actor, "proofs");
  const input = hrSalaryDeclarationDecideSchema.parse(body);
  const rules = await rulesOfYear((await byId(prisma, id)).taxYear);
  const done = await salaryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrSalaryDeclaration\` WHERE id = ${id} FOR UPDATE`;
    const record = await byId(tx, id);
    if (sameUserId(record.userId, actor.id)) throw salaryOwn("Nobody checks their own declaration. Another person has to do it.");
    const claim = record.claims.find((c) => c.id === input.itemId) ?? null;
    const job = jobsOf(record).find((p) => p.id === input.itemId) ?? null;
    if (record.version !== input.seen && wishDecided(record, job, input, actor.id)) return null;
    const line = claim ?? job;
    if (!line) throw salaryNotFound();
    assertFits(input, claim?.details ?? null, rules);
    const next = outcomeOf(input, claim?.details.declared ?? null);
    const leaving = job !== null && record.leaving.includes(job);
    const same = !leaving && line.state === next.state && line.decidedById !== null && sameUserId(line.decidedById, actor.id) && (claim === null || claim.details.accepted === next.accepted) && JSON.stringify(line.decision) === JSON.stringify(next.decision);
    // The same request again.
    if (same) return null;
    if (record.version !== input.seen) throw salaryChanged();
    if (await isYearPaid(tx, record.taxYear)) throw salaryState(YEAR_PAID);
    if (leaving) await decideLeaving(tx, actor, record, job, input);
    else await decideLine(tx, actor, record, { claim, job }, next);
    await tx.hrSalaryDeclaration.update({ where: { id }, data: { version: { increment: 1 } }, select: { id: true } });
    // What the claim is for stays out of the log: it can tell about health.
    await salaryAudit(tx, actor, "claim_decided", DECLARATION, id, { subjectUserId: record.userId, year: record.taxYear, itemId: line.id, decision: input.decision, ...(leaving ? { wish: "TAKE_OUT" } : {}) });
    const left = [...record.claims, ...record.previous].filter((l) => l.id !== line.id && l.state === "WAITING").length + record.leaving.filter((l) => l.id !== line.id && replacementOf(record, l) === null).length;
    return { userId: record.userId, tell: left === 0 || next.state !== "ACCEPTED" };
  });
  if (done?.tell) runInBackground(tellPerson(done.userId, "Your tax declaration was checked", "Open My tax to see what was decided."), "hr-salary notice");
  return shown(actor, id);
}
async function tellPerson(userId: string, title: string, body: string): Promise<void> {
  const person = await prisma.user.findFirst({ where: { id: userId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
  if (person) await sendHrNotice("hr.salary", person, { title, body, link: MY_TAX_LINK, email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
}

/** One person may change their declaration beyond the last day, never beyond the end of the tax year. */
export async function openTaxDeclaration(actor: SalaryActor, body: unknown): Promise<HrSalaryDeclarationView> {
  await requireRight(actor, "proofs");
  const { userId, year, until } = hrSalaryDeclarationOpenSchema.parse(body);
  if (sameUserId(userId, actor.id)) throw salaryOwn("Nobody opens their own declaration. Another person has to do it.");
  if (year !== currentTaxYear()) throw salaryState("Only the declaration of this tax year can be opened.");
  if (until < hrToday().toISOString().slice(0, 10) || until > taxYearEnd(year)) throw salaryInvalid(`Choose a day from today to ${dayInWords(taxYearEnd(year))}.`);
  const { id, changed } = await salaryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
    const person = await tx.user.findFirst({ where: { AND: [EMPLOYEE_WHERE, { id: userId, deletedAt: null }] }, select: { id: true } });
    if (person?.id !== userId) throw salaryInvalid("Choose an employee.");
    await assertHrUserNotErased(tx, userId);
    if ((await loadTaxDays(tx, year)) === null) throw salaryState("The set-up doesn't have the days for tax declarations yet.");
    if (await isYearPaid(tx, year)) throw salaryState(YEAR_PAID);
    await tx.$queryRaw`SELECT id FROM \`HrSalaryDeclaration\` WHERE userId = ${userId} AND taxYear = ${year} FOR UPDATE`;
    const now = await tx.hrSalaryDeclaration.findUnique({ where: { userId_taxYear: { userId, taxYear: year } }, select: { id: true, openUntil: true } });
    if (now?.openUntil === until) return { id: now.id, changed: false };
    const declarationId = now?.id ?? randomUUID();
    const data = { openUntil: until, openedById: actor.id };
    // The version stays: nothing that counts has changed.
    if (now) await tx.hrSalaryDeclaration.update({ where: { id: declarationId }, data, select: { id: true } });
    else await tx.hrSalaryDeclaration.create({ data: { id: declarationId, userId, taxYear: year, ...data }, select: { id: true } });
    await salaryAudit(tx, actor, "declaration_opened", DECLARATION, declarationId, { subjectUserId: userId, year, until });
    return { id: declarationId, changed: true };
  });
  if (changed) runInBackground(tellPerson(userId, "You can change your tax declaration", `It is open for you until ${dayInWords(until)}.`), "hr-salary notice");
  return shown(actor, id);
}
