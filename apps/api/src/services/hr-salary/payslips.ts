/**
 * Payslips, made each time one is asked for, from the approved result only. Nothing is stored and nothing is mailed: the message says that one
 * is ready. The person opens their own, while "People can see their own results" is on; everybody else's is for whoever may see results.
 * Somebody who has left can't sign in any more: whoever may see results downloads it and gives it to them. There is no open link.
 */
import type { HrSalaryPayslipRow, HrSalaryPayslips } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { sendHrNotice } from "../hr-notice.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { isSalaryApprovedByProfessional } from "../salary-tax/platform.js";
import { getSalarySettings, requireOwnResults, requireRight } from "./access.js";
import { openSalt } from "./calculate.js";
import { amountText, dayHere, salaryAudit, salaryNotFound, salaryState, uniqueIds, type SalaryActor } from "./core.js";
import { APPROVED, approvedRunWith, loadApprovedRun, NOT_WHAT_WAS_APPROVED, type ApprovedRun } from "./outputs.js";
import { renderPayslip, type Payslip } from "./payslip-pdf.js";
import { eachResult } from "./gather.js";
import { figuresOf, hasPayslip, openChecked, openStored, ownFigures } from "./result.js";
import { standingOf } from "./run-views.js";
import { settlementOf } from "./settlement-facts.js";
import { paymentsOf, type Amounts } from "./settlement-parts.js";

export interface PayslipFile {
  bytes: Buffer;
  mime: string;
  name: string;
}
/** The month and the beginning of the mark: the same figures always have the same number, and it tells nothing about them. */
const numberOf = (month: string, mac: string) => `${month}-${mac.slice(0, 10).toUpperCase()}`;

/** For each month, the approved months that hold a correction of it. */
async function correctionsOf(userId: string): Promise<Map<string, string[]>> {
  const paid = await prisma.hrSalaryCorrection.findMany({ where: { userId, state: "PAID", inRunId: { not: null } }, select: { forMonth: true, inRunId: true } });
  const months = new Map((await prisma.hrSalaryRun.findMany({ where: { id: { in: paid.flatMap((p) => p.inRunId ?? []) }, state: APPROVED }, select: { id: true, month: true } })).map((r) => [r.id, r.month]));
  const out = new Map<string, string[]>();
  for (const p of paid) {
    const month = months.get(p.inRunId ?? "");
    if (month !== undefined) out.set(p.forMonth, uniqueIds([...(out.get(p.forMonth) ?? []), month]));
  }
  return out;
}

export async function listMyPayslips(actor: SalaryActor): Promise<HrSalaryPayslips> {
  await requireOwnResults(actor);
  const rows = await prisma.hrSalaryResult.findMany({ where: { userId: actor.id, state: "OK", erasedAt: null }, omit: { inputEnc: false, resultEnc: false } });
  const runs = new Map((await prisma.hrSalaryRun.findMany({ where: { calcId: { in: rows.map((r) => r.calcId) }, state: APPROVED }, select: { calcId: true, month: true, paidOn: true, approvedAt: true, state: true, trial: true, kind: true } })).map((r) => [r.calcId, r]));
  const [approvedNow, corrected] = await Promise.all([isSalaryApprovedByProfessional(), correctionsOf(actor.id)]);
  const items = rows.flatMap((r): HrSalaryPayslipRow[] => {
    const run = runs.get(r.calcId);
    const stored = run && openStored(r);
    if (stored && !hasPayslip(stored)) return [];
    return run ? [{ month: run.month, paidOn: run.paidOn, approvedAt: run.approvedAt?.toISOString() ?? null, number: numberOf(run.month, r.mac), correctedIn: corrected.get(run.month) ?? [], settlement: run.kind === "SETTLEMENT", ...standingOf(run, approvedNow) }] : [];
  });
  await salaryAudit(prisma, actor, "own_payslips_viewed", "HrSalaryResult", "own", { subjectUserId: actor.id });
  return { items: items.sort((a, b) => b.month.localeCompare(a.month)) };
}

async function settlementOn(run: ApprovedRun, amounts: Amounts | undefined): Promise<Payslip["settlement"]> {
  if (run.kind !== "SETTLEMENT") return null;
  const row = await settlementOf(prisma, run.id);
  if (amounts === undefined) throw salaryState(NOT_WHAT_WAS_APPROVED);
  return { lastDay: row.lastDay, payments: paymentsOf(row, amounts).map((p) => ({ part: p.part, amount: amountText(p.amount!), dueOn: p.dueOn!, paidOn: p.paidOn })) };
}
/** null: this run has no payslip for this person, or they were not employed in the month and nothing was paid. */
async function payslipOf(run: ApprovedRun, userId: string): Promise<PayslipFile | null> {
  const row = await prisma.hrSalaryResult.findFirst({ where: { calcId: run.calcId ?? "", userId, state: "OK", erasedAt: null }, omit: { inputEnc: false, resultEnc: false, sumsEnc: false, refusalEnc: false } });
  if (row?.userId !== userId) return null;
  const open = openChecked(row, openSalt(run));
  if (!open?.input || !open.result) throw salaryState(NOT_WHAT_WAS_APPROVED);
  if (!hasPayslip({ input: open.input, result: open.result })) return null;
  const [person, company, approvedNow, corrected] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, employeeCode: true, designation: true } }),
    hrCompanyName(),
    isSalaryApprovedByProfessional(),
    correctionsOf(userId)
  ]);
  if (person === null) return null;
  const number = numberOf(run.month, row.mac);
  const bytes = await renderPayslip({
    company,
    month: run.month,
    number,
    person: { name: person.name, employeeCode: person.employeeCode, jobTitle: person.designation },
    approvedOn: dayHere(run.approvedAt!),
    paidOn: run.paidOn,
    ...standingOf(run, approvedNow),
    figures: ownFigures(figuresOf({ input: open.input, result: open.result })),
    settlement: await settlementOn(run, open.sums?.parts),
    correctedIn: corrected.get(run.month) ?? []
  });
  return { bytes, mime: "application/pdf", name: `payslip-${number}.pdf` };
}

export async function openMyPayslip(actor: SalaryActor, month: string): Promise<PayslipFile> {
  await requireOwnResults(actor);
  const run = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? await approvedRunWith(month, actor.id) : null;
  const file = run && (await payslipOf(run, actor.id));
  if (!run || !file) throw salaryNotFound();
  await salaryAudit(prisma, actor, "own_payslip_downloaded", "HrSalaryResult", run.id, { subjectUserId: actor.id, month });
  return file;
}
/** On record before it is given out. Never the reader's own: that is under "My salary". */
export async function openPayslipOf(actor: SalaryActor, runId: string, userId: string): Promise<PayslipFile> {
  await requireRight(actor, "view");
  if (sameUserId(userId, actor.id)) throw salaryNotFound();
  const run = await loadApprovedRun(runId);
  const file = await payslipOf(run, userId);
  if (file === null) throw salaryNotFound();
  await salaryAudit(prisma, actor, "payslip_downloaded", "HrSalaryResult", run.id, { subjectUserId: userId, month: run.month });
  return file;
}

/** To everybody the month pays who can open their own. No amount, and only that it is there. */
export async function tellPayslipsReady(run: { calcId: string | null; month: string }): Promise<void> {
  if (!(await getSalarySettings()).peopleSeeOwn) return;
  const paid: string[] = [];
  await eachResult(prisma, run.calcId ?? "", { inputEnc: false, resultEnc: false }, (rows) => {
    for (const row of rows) {
      const stored = row.state === "OK" ? openStored(row) : null;
      if (stored && hasPayslip(stored)) paid.push(row.userId);
    }
  });
  const people = await prisma.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { id: { in: paid } }] }, select: { id: true, name: true }, orderBy: { id: "asc" } });
  for (const p of people) {
    await sendHrNotice("hr.salary", p, { title: `Your payslip for ${payrollMonthLabel(run.month)} is ready`, body: "Open My salary to download it.", link: "/app/my-salary", email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
  }
}
