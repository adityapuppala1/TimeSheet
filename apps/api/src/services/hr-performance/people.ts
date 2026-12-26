/** Who a cycle includes, with whose review and which grade (programme phase 6 D3, D5, D6). Reads only. */
import {
  hrOrgTextKey,
  hrPerfCompetenciesFor,
  type HrOrgPerson,
  type HrPerfCompetency,
  type HrPerfCycleInput,
  type HrPerfCyclePreview
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { HR_ORG_PERSON_WHERE, hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import type { Tx } from "./core.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

export interface PerfPlace {
  departmentId: string | null;
  departmentName: string | null;
  gradeId: string | null;
}
export interface PerfCandidate extends PerfPlace {
  userId: string;
  reviewerId: string | null;
  /** HR named the reviewer, and it is not the person's manager. */
  reviewerNamed: boolean;
}

export const PERSON = { id: true, managerId: true, department: true, designation: true, employmentType: true, joinDate: true } as const satisfies Prisma.UserSelect;
export type PersonRow = Prisma.UserGetPayload<{ select: typeof PERSON }>;

/** Department and grade of people. A held position decides; else the text on the account, matched by the organisation. */
export async function placesOf(db: Tx, people: readonly PersonRow[]): Promise<{ places: Map<string, PerfPlace>; under: (ids: readonly string[]) => Set<string> }> {
  const [departments, designations, texts, positions] = await Promise.all([
    db.hrDepartment.findMany({ select: { id: true, name: true, parentId: true } }),
    db.hrDesignation.findMany({ select: { id: true, gradeId: true } }),
    db.hrOrgText.findMany({ select: { kind: true, textKey: true, targetId: true } }),
    db.hrPosition.findMany({ where: { holderId: { not: null } }, select: { holderId: true, departmentId: true, designationId: true, gradeId: true } })
  ]);
  const nameOf = new Map(departments.map((d) => [d.id, d.name]));
  const gradeOf = new Map(designations.map((d) => [d.id, d.gradeId]));
  const target = new Map(texts.map((t) => [`${t.kind}:${t.textKey}`, t.targetId]));
  const held = new Map(positions.map((p) => [p.holderId, p]));
  const placeOf = (person: PersonRow): PerfPlace => {
    const position = held.get(person.id);
    const departmentId = position?.departmentId ?? target.get(`DEPARTMENT:${hrOrgTextKey(person.department)}`) ?? null;
    const designationId = position?.designationId ?? target.get(`DESIGNATION:${hrOrgTextKey(person.designation)}`) ?? null;
    const own = person.department?.trim() ? person.department.trim().slice(0, 191) : null;
    return {
      departmentId,
      departmentName: (departmentId === null ? null : nameOf.get(departmentId)) ?? own,
      gradeId: position?.gradeId ?? (designationId === null ? null : (gradeOf.get(designationId) ?? null))
    };
  };
  const under = (ids: readonly string[]) => {
    const all = new Set(ids);
    // At most as many rounds as there are levels; a loop in the table adds nothing new and ends it.
    for (let before = -1; before !== all.size; ) {
      before = all.size;
      for (const d of departments) if (d.parentId !== null && all.has(d.parentId)) all.add(d.id);
    }
    return all;
  };
  return { places: new Map(people.map((p) => [p.id, placeOf(p)])), under };
}

/** Which of these are active people who may review somebody. */
async function activeOf(db: Tx, ids: Iterable<string | null>): Promise<Set<string>> {
  const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
  const rows = await db.user.findMany({ where: { id: { in: wanted }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

function withReviewer(person: PersonRow, named: string | undefined, active: ReadonlySet<string>): { reviewerId: string | null; reviewerNamed: boolean } {
  const wanted = named ?? person.managerId;
  const reviewerId = wanted !== null && wanted !== person.id && active.has(wanted) ? wanted : null;
  return { reviewerId, reviewerNamed: reviewerId !== null && reviewerId !== person.managerId };
}

/** Everybody the audience includes now, also those without a reviewer. */
export async function resolvePerfAudience(db: Tx, cycle: Pick<HrPerfCycleInput, "audience" | "reviewers">): Promise<PerfCandidate[]> {
  const { audience } = cycle;
  const rows = await db.user.findMany({ where: { ...ACTIVE_EMPLOYEE_WHERE, id: { notIn: audience.excludeIds } }, select: PERSON, orderBy: { id: "asc" } });
  const { places, under } = await placesOf(db, rows);
  const departments = audience.departmentIds.length === 0 ? null : under(audience.departmentIds);
  const included = rows.filter((p) => {
    const place = places.get(p.id);
    if (departments !== null && !(place?.departmentId && departments.has(place.departmentId))) return false;
    if (p.employmentType !== null && !audience.employmentTypes.includes(p.employmentType)) return false;
    return audience.joinedBy === null || p.joinDate === null || p.joinDate.toISOString().slice(0, 10) <= audience.joinedBy;
  });
  const named = new Map(cycle.reviewers.map((r) => [r.personId, r.reviewerId]));
  const active = await activeOf(db, [...included.map((p) => p.managerId), ...named.values()]);
  return included.map((p) => ({ userId: p.id, ...withReviewer(p, named.get(p.id), active), ...(places.get(p.id) as PerfPlace) }));
}

/** Single people HR adds or hands over, by id; a missing id is not an active employee. */
export async function perfCandidates(db: Tx, wanted: ReadonlyArray<{ personId: string; reviewerId: string | null }>): Promise<Map<string, PerfCandidate>> {
  const rows = await db.user.findMany({ where: { id: { in: wanted.map((w) => w.personId) }, ...ACTIVE_EMPLOYEE_WHERE }, select: PERSON });
  const [{ places }, active] = await Promise.all([placesOf(db, rows), activeOf(db, [...rows.map((r) => r.managerId), ...wanted.map((w) => w.reviewerId)])]);
  const named = new Map(wanted.map((w) => [w.personId, w.reviewerId ?? undefined]));
  return new Map(rows.map((p) => [p.id, { userId: p.id, ...withReviewer(p, named.get(p.id), active), ...(places.get(p.id) as PerfPlace) }]));
}

const NO_REVIEWER_SHOWN = 200;
const REVIEWERS_SHOWN = 50;

export async function perfPreview(cycle: HrPerfCycleInput, competencies: readonly HrPerfCompetency[]): Promise<HrPerfCyclePreview> {
  const all = await resolvePerfAudience(prisma, cycle);
  const included = all.filter((p) => p.reviewerId !== null);
  const without = all.filter((p) => p.reviewerId === null);
  const overlapping = await prisma.hrPerfCycle.findMany({ where: { status: "OPEN", periodStart: { lte: cycle.periodEnd }, periodEnd: { gte: cycle.periodStart } }, select: { id: true } });
  const elsewhere = overlapping.length === 0 ? [] : await prisma.hrPerfEntry.findMany({ where: { cycleId: { in: overlapping.map((c) => c.id) }, state: { not: "LEFT_OUT" } }, select: { userId: true }, distinct: ["userId"] });
  const there = new Set(elsewhere.map((e) => e.userId));
  const load = new Map<string, number>();
  for (const p of included) load.set(p.reviewerId as string, (load.get(p.reviewerId as string) ?? 0) + 1);
  const people = await loadHrOrgPeople(prisma, [...without.map((p) => p.userId), ...load.keys()]);
  const personOf = (id: string) => hrOrgPersonOf(people, id) as HrOrgPerson;
  const byName = (a: HrOrgPerson, b: HrOrgPerson) => a.name.localeCompare(b.name);
  return {
    people: included.length,
    noReviewer: without.map((p) => personOf(p.userId)).sort(byName).slice(0, NO_REVIEWER_SHOWN),
    noReviewerTotal: without.length,
    noCompetencies: cycle.competenciesWeight === 0 ? 0 : included.filter((p) => hrPerfCompetenciesFor(competencies, p.gradeId).length === 0).length,
    inAnotherCycle: included.filter((p) => there.has(p.userId)).length,
    reviewers: [...load]
      .map(([id, n]) => ({ reviewer: personOf(id), people: n }))
      .sort((a, b) => b.people - a.people || byName(a.reviewer, b.reviewer))
      .slice(0, REVIEWERS_SHOWN)
  };
}
