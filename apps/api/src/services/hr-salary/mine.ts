/**
 * A person's own salary: approved results only, never a trial and never one that waits, and only while "People can see their own results" is
 * on. Whose they are is who is signed in; nothing in the request can say otherwise. Every opening is on record.
 */
import type { HrSalaryMine, HrSalaryResultView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isSalaryApprovedByProfessional } from "../salary-tax/platform.js";
import { requireOwnResults } from "./access.js";
import { amountText, salaryAudit, salaryNotFound, type SalaryActor } from "./core.js";
import { openSums } from "./gather.js";
import { approvedRunWith } from "./outputs.js";
import { ownFigures } from "./result.js";
import { resultView, standingOfRuns } from "./run-views.js";
import { amountsOf, ownSettlement } from "./settlement-parts.js";

const APPROVED = { in: ["APPROVED", "PAID"] };
export async function getMySalary(actor: SalaryActor): Promise<HrSalaryMine> {
  await requireOwnResults(actor);
  const rows = await prisma.hrSalaryResult.findMany({ where: { userId: actor.id, state: "OK", erasedAt: null }, omit: { sumsEnc: false } });
  const runs = new Map((await prisma.hrSalaryRun.findMany({ where: { calcId: { in: rows.map((r) => r.calcId) }, state: APPROVED }, select: { id: true, kind: true, calcId: true, month: true, paidOn: true, state: true, trial: true } })).map((r) => [r.calcId, r]));
  const months: HrSalaryMine["months"] = [];
  for (const r of rows) {
    const run = runs.get(r.calcId);
    const sums = run && openSums(r);
    if (run && sums) months.push({ month: run.month, netPay: amountText(sums.net), paidOn: run.paidOn, settlement: await ownSettlement(prisma, run, sums.parts ?? null) });
  }
  const shown = [...runs.values()].filter((r) => months.some((m) => m.month === r.month));
  const standing = standingOfRuns(shown, await isSalaryApprovedByProfessional());
  await salaryAudit(prisma, actor, "own_results_viewed", "HrSalaryResult", "own", { subjectUserId: actor.id });
  return { ...standing, months: months.sort((a, b) => b.month.localeCompare(a.month)) };
}
export async function getMySalaryMonth(actor: SalaryActor, month: string): Promise<HrSalaryResultView> {
  await requireOwnResults(actor);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw salaryNotFound();
  const run = await approvedRunWith(month, actor.id);
  const view = run && (await resultView(run, actor.id));
  if (view?.state !== "OK" || view.figures === null) throw salaryNotFound();
  await salaryAudit(prisma, actor, "own_result_viewed", "HrSalaryResult", run!.id, { subjectUserId: actor.id, month });
  return { ...view, settlement: await ownSettlement(prisma, run!, await amountsOf(prisma, run!)), figures: ownFigures(view.figures) };
}
