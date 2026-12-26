/**
 * Is a requisition in budget (programme phase 2 D9)? One rule for the preview and for submission, with the sentence that tells the
 * requester why.
 */
import type { Prisma } from "@prisma/client";
import { hrOpeningsByDepartment, hrPeopleByDepartment } from "../hr-positions/headcount-plan.service.js";

export interface HrBudgetFacts {
  /** The position's flag; null without a position. */
  positionBudgeted: boolean | null;
  quarter: number;
  year: number;
  /** The plan for that quarter; null = not planned. */
  approved: number | null;
  people: number;
  /** Openings already pending or approved, without this requisition. */
  otherOpenings: number;
  openings: number;
}

export interface HrBudgetAnswer {
  inBudget: boolean;
  budgetNote: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `figures` false: the caller may not see the plan and the headcount, so the sentence gives the answer without them. */
export function hrBudgetAnswer(f: HrBudgetFacts, figures = true): HrBudgetAnswer {
  if (f.positionBudgeted !== null) return { inBudget: f.positionBudgeted, budgetNote: f.positionBudgeted ? "The position is budgeted." : "The position is not budgeted." };
  const quarter = `quarter ${f.quarter} of ${f.year}`;
  if (f.approved === null) return { inBudget: false, budgetNote: `The department has no headcount plan for ${quarter}.` };
  const needed = f.people + f.otherOpenings + f.openings;
  const sum = `${count(f.people, "person", "people")}, ${count(f.otherOpenings, "other opening", "other openings")} and ${count(f.openings, "opening", "openings")} here make ${needed}`;
  const inBudget = needed <= f.approved;
  if (!figures) return { inBudget, budgetNote: `The plan for ${quarter} ${inBudget ? "has room for this." : "has no room for this."}` };
  return { inBudget, budgetNote: `The plan for ${quarter} is ${f.approved}: ${sum}${inBudget ? "." : ", which is over it."}` };
}

export interface HrBudgetQuestion {
  position: { budgeted: boolean } | null;
  departmentId: string;
  openings: number;
  hireBy: Date;
  /** The requisition itself, so it is never counted twice. */
  requisitionId: string | null;
  /** May the caller read the numbers behind the answer? */
  figures?: boolean;
}

export async function hrBudgetFor(db: Prisma.TransactionClient, q: HrBudgetQuestion): Promise<HrBudgetAnswer> {
  const year = q.hireBy.getUTCFullYear();
  const quarter = Math.floor(q.hireBy.getUTCMonth() / 3) + 1;
  const base = { quarter, year, openings: q.openings };
  if (q.position) return hrBudgetAnswer({ ...base, positionBudgeted: q.position.budgeted, approved: null, people: 0, otherOpenings: 0 });
  const [plan, people, openings] = await Promise.all([
    db.hrHeadcountPlan.findFirst({ where: { departmentId: q.departmentId, year, quarter }, select: { approved: true } }),
    hrPeopleByDepartment(db),
    hrOpeningsByDepartment(db, q.requisitionId)
  ]);
  return hrBudgetAnswer({ ...base, positionBudgeted: null, approved: plan?.approved ?? null, people: people.get(q.departmentId) ?? 0, otherOpenings: openings.get(q.departmentId) ?? 0 }, q.figures);
}
