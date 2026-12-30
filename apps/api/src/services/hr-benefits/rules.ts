/** Who may have a plan, and on which days a cover counts. */
import type { HrBenefitEnrolment, HrBenefitPlan } from "@prisma/client";
import { hrBenefitSlot, type HrBenefitEndReason, type HrBenefitKind, type HrBenefitLevel, type HrBenefitRelation, type HrBenefitRules } from "@timesheet/shared";
import { loadHrAudience, type HrAudienceDirectory } from "../hr-audience.js";
import { addMonths, dateOf, dayOf, dayOrNull, earlier, type Tx } from "./core.js";

/* ---------- Plans ---------- */

export type PlanRow = Omit<HrBenefitPlan, "kind" | "levels" | "relations" | "rules"> & { kind: HrBenefitKind; levels: HrBenefitLevel[]; relations: HrBenefitRelation[]; rules: HrBenefitRules; slot: string };
/** The columns only the shared schema writes. */
export function planOf(row: HrBenefitPlan): PlanRow {
  const kind = row.kind as HrBenefitKind;
  return { ...row, kind, levels: row.levels as HrBenefitLevel[], relations: row.relations as HrBenefitRelation[], rules: row.rules as unknown as HrBenefitRules, slot: hrBenefitSlot(kind, row.id) };
}

/* ---------- People ---------- */

export interface BenefitPerson {
  id: string;
  name: string;
  departmentId: string | null;
  siteId: string | null;
  gradeId: string | null;
  employmentType: string | null;
  joinDate: string | null;
  lastWorkingDate: string | null;
}
export interface BenefitPeople {
  people: BenefitPerson[];
  under: HrAudienceDirectory["under"];
}
/** Employees who work here now, or the one asked for. The grade is that of the position they hold, else of their job title. */
export async function loadBenefitPeople(db: Tx, userId?: string): Promise<BenefitPeople> {
  const directory = await loadHrAudience(db, userId === undefined ? {} : { id: userId });
  const ids = { in: directory.people.map((p) => p.id) };
  const [users, positions, titles] = await Promise.all([
    db.user.findMany({ where: { id: ids }, select: { id: true, employmentType: true, joinDate: true, lastWorkingDate: true } }),
    db.hrPosition.findMany({ where: { holderId: ids }, select: { holderId: true, gradeId: true } }),
    db.hrDesignation.findMany({ select: { id: true, gradeId: true } })
  ]);
  const [userOf, positionOf, titleOf] = [new Map(users.map((u) => [u.id, u])), new Map(positions.map((p) => [p.holderId, p.gradeId])), new Map(titles.map((t) => [t.id, t.gradeId]))];
  return {
    under: directory.under,
    people: directory.people.map((p) => {
      const user = userOf.get(p.id);
      return {
        id: p.id,
        name: p.name,
        departmentId: p.departmentId,
        siteId: p.siteId,
        gradeId: positionOf.get(p.id) ?? (p.designationId === null ? null : (titleOf.get(p.designationId) ?? null)),
        employmentType: user?.employmentType ?? null,
        joinDate: dayOrNull(user?.joinDate ?? null),
        lastWorkingDate: dayOrNull(user?.lastWorkingDate ?? null)
      };
    })
  };
}

/** The first day on which the months of service are reached; null: never, because there is no start date. */
export function servedFrom(rules: HrBenefitRules, person: Pick<BenefitPerson, "joinDate">): string | null {
  if (rules.minServiceMonths === 0) return person.joinDate ?? "0001-01-01";
  return person.joinDate === null ? null : addMonths(person.joinDate, rules.minServiceMonths);
}

/** Why somebody may not have a plan from `day` on, or null. The words name the rule, never what is on the person's record. */
export function ruleProblem(rules: HrBenefitRules, person: BenefitPerson, under: BenefitPeople["under"], day: string): string | null {
  const has = (ids: ReadonlySet<string> | readonly string[], id: string | null) => id !== null && new Set(ids).has(id);
  if (rules.departmentIds.length > 0 && !has(under(rules.departmentIds), person.departmentId)) return "This plan is not open to this department.";
  if (rules.siteIds.length > 0 && !has(rules.siteIds, person.siteId)) return "This plan is not open to this site.";
  if (rules.gradeIds.length > 0 && !has(rules.gradeIds, person.gradeId)) return "This plan is not open to this grade.";
  if (rules.employmentTypes.length > 0 && !has(rules.employmentTypes, person.employmentType)) return "This plan is not open to this employment type.";
  const served = servedFrom(rules, person);
  if (served === null || served > day) return "The length of service this plan needs is not reached on the first day of cover.";
  if (person.lastWorkingDate !== null && person.lastWorkingDate < day) return "Cover would start after the last working day.";
  return null;
}

/* ---------- Cover ---------- */

type Ends = Pick<HrBenefitEnrolment, "endsOn" | "leftOn" | "leftFinal">;
type Cover = Ends & Pick<HrBenefitEnrolment, "status" | "choice" | "startsOn">;
/**
 * The day the person left, as far as this cover goes. The last working day on the account decides, so moving it moves the end of cover. When
 * it is taken off the account, the one that was written on the cover stays, until HR undoes it. leftFinal: they came back since.
 */
export const leftOnOf = (row: Omit<Ends, "endsOn">, lastWorkingDate: Date | null): string | null => {
  const [account, written] = [dayOrNull(lastWorkingDate), dayOrNull(row.leftOn)];
  return row.leftFinal ? earlier(written, account) : (account ?? written);
};
/** The last day of cover, whether or not the worker has written it yet. */
export const coverEnd = (row: Ends, lastWorkingDate: Date | null): string | null => earlier(dayOrNull(row.endsOn), leftOnOf(row, lastWorkingDate));
export function endReasonOf(row: Ends & Pick<HrBenefitEnrolment, "endReason">, lastWorkingDate: Date | null): HrBenefitEndReason | null {
  const end = coverEnd(row, lastWorkingDate);
  if (end === null) return null;
  return dayOrNull(row.endsOn) === end ? (row.endReason as HrBenefitEndReason) : "LEFT";
}
export function inForceOn(row: Cover, lastWorkingDate: Date | null, day: string): boolean {
  const end = coverEnd(row, lastWorkingDate);
  return row.status === "APPROVED" && row.choice === "ENROL" && dayOf(row.startsOn) <= day && (end === null || end >= day);
}
/** For a query: approved covers that may still count on `day` or later. */
export const runningCover = (day: string) => {
  const from = { gte: dateOf(day) };
  return { status: "APPROVED", choice: "ENROL", AND: [{ OR: [{ endsOn: null }, { endsOn: from }] }, { OR: [{ leftOn: null }, { leftOn: from }] }] };
};
