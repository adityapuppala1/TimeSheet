/**
 * Who an announcement, a survey or a course is for. The audience is stored as a rule (everybody, departments, sites or roles) and worked
 * out each time it is asked, so somebody who moves gets what is right for them now. Employees only, by the account tag
 * (ACTIVE_EMPLOYEE_WHERE): an auditor, a client account and an AI teammate are in no audience.
 */
import type { Prisma } from "@prisma/client";
import { ACCESS_ROLE_LABELS, ACCESS_ROLES, hrOrgTextKey, type HrAudience, type HrAudienceKind, type HrAudienceOptions, type HrAudienceView } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { ACTIVE_EMPLOYEE_WHERE } from "./people-visibility.service.js";

type Tx = Prisma.TransactionClient;

export interface HrAudiencePerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  managerId: string | null;
  departmentId: string | null;
  /** The name to show: the department's, else the text on the account. */
  department: string | null;
  designationId: string | null;
  siteId: string | null;
  roles: string[];
}
export interface HrAudienceDirectory {
  people: HrAudiencePerson[];
  /** These departments and all under them. */
  under: (departmentIds: readonly string[]) => Set<string>;
}

const PERSON = {
  id: true, name: true, avatarUrl: true, managerId: true, department: true, designation: true, siteId: true,
  role: { select: { name: true } },
  userRoles: { select: { role: { select: { name: true } } } }
} as const satisfies Prisma.UserSelect;

/** Every active employee, or those `where` leaves. A held position decides the department and job title, else the text on the account. */
export async function loadHrAudience(db: Tx, where: Prisma.UserWhereInput = {}): Promise<HrAudienceDirectory> {
  const [rows, departments, texts, positions] = await Promise.all([
    db.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, where] }, select: PERSON, orderBy: [{ name: "asc" }, { id: "asc" }] }),
    db.hrDepartment.findMany({ select: { id: true, name: true, parentId: true } }),
    db.hrOrgText.findMany({ select: { kind: true, textKey: true, targetId: true } }),
    db.hrPosition.findMany({ where: { holderId: { not: null } }, select: { holderId: true, departmentId: true, designationId: true } })
  ]);
  const nameOf = new Map(departments.map((d) => [d.id, d.name]));
  const target = new Map(texts.map((t) => [`${t.kind}:${t.textKey}`, t.targetId]));
  const held = new Map(positions.map((p) => [p.holderId, p]));
  const people = rows.map((r): HrAudiencePerson => {
    const position = held.get(r.id);
    const departmentId = position?.departmentId ?? target.get(`DEPARTMENT:${hrOrgTextKey(r.department)}`) ?? null;
    const own = r.department?.trim() || null;
    return {
      id: r.id,
      name: r.name,
      avatarUrl: r.avatarUrl,
      managerId: r.managerId,
      departmentId,
      department: (departmentId === null ? null : nameOf.get(departmentId)) ?? own,
      designationId: position?.designationId ?? target.get(`DESIGNATION:${hrOrgTextKey(r.designation)}`) ?? null,
      siteId: r.siteId,
      roles: [...new Set([r.role.name as string, ...r.userRoles.map((u) => u.role.name as string)])]
    };
  });
  const under = (ids: readonly string[]) => {
    const all = new Set(ids);
    // At most as many rounds as there are levels; a loop in the table adds nothing new and ends it.
    for (let before = -1; before !== all.size; ) {
      before = all.size;
      for (const d of departments) if (d.parentId !== null && all.has(d.parentId)) all.add(d.id);
    }
    return all;
  };
  return { people, under };
}

/** One active employee, or null: anybody else is in no audience. */
export async function loadHrAudiencePerson(db: Tx, userId: string): Promise<{ person: HrAudiencePerson | null; directory: HrAudienceDirectory }> {
  const directory = await loadHrAudience(db, { id: userId });
  return { person: directory.people[0] ?? null, directory };
}

const belongs: Record<HrAudienceKind, (p: HrAudiencePerson, ids: ReadonlySet<string>) => boolean> = {
  ALL: () => true,
  DEPARTMENT: (p, ids) => p.departmentId !== null && ids.has(p.departmentId),
  SITE: (p, ids) => p.siteId !== null && ids.has(p.siteId),
  ROLE: (p, ids) => p.roles.some((r) => ids.has(r))
};
export function hrAudienceTest(audience: HrAudience, directory: Pick<HrAudienceDirectory, "under">): (person: HrAudiencePerson) => boolean {
  const ids = audience.kind === "DEPARTMENT" ? directory.under(audience.ids) : new Set(audience.ids);
  return (person) => belongs[audience.kind](person, ids);
}

/** The two columns every one of these tables has. Only the services write them, through the shared schema. */
export const hrAudienceOf = (row: { audienceKind: string; audienceIds: Prisma.JsonValue }): HrAudience => ({ kind: row.audienceKind as HrAudienceKind, ids: row.audienceIds as string[] });
export const hrAudienceColumns = (a: HrAudience) => ({ audienceKind: a.kind, audienceIds: a.ids });

const GONE = "a deleted one";
/** Words for each audience, with today's names. */
export async function hrAudienceViews(db: Tx, audiences: readonly HrAudience[]): Promise<HrAudienceView[]> {
  const idsOf = (kind: HrAudienceKind) => [...new Set(audiences.filter((a) => a.kind === kind).flatMap((a) => a.ids))];
  const [departments, sites] = await Promise.all([
    db.hrDepartment.findMany({ where: { id: { in: idsOf("DEPARTMENT") } }, select: { id: true, name: true } }),
    db.attendanceSite.findMany({ where: { id: { in: idsOf("SITE") } }, select: { id: true, name: true } })
  ]);
  const names = new Map<string, string>([...departments, ...sites].map((r) => [r.id, r.name]));
  for (const role of ACCESS_ROLES) names.set(role, ACCESS_ROLE_LABELS[role]);
  return audiences.map((a) => ({ ...a, text: a.kind === "ALL" ? "Everybody" : a.ids.map((id) => names.get(id) ?? GONE).join(", ") }));
}

export async function getHrAudienceOptions(): Promise<HrAudienceOptions> {
  const [departments, sites] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { archivedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.attendanceSite.findMany({ where: { enabled: true }, select: { id: true, name: true }, orderBy: { name: "asc" } })
  ]);
  return { departments, sites, roles: ACCESS_ROLES.map((id) => ({ id, name: ACCESS_ROLE_LABELS[id] })) };
}

const invalid = () => new AppError(422, "Choose who it is for from the list.", { code: "HR_AUDIENCE_INVALID" });
/** Every id names something that exists. */
export async function assertHrAudience(db: Tx, audience: HrAudience): Promise<void> {
  const known: Record<HrAudienceKind, () => Promise<{ id: string }[]>> = {
    ALL: async () => [],
    DEPARTMENT: () => db.hrDepartment.findMany({ where: { id: { in: audience.ids } }, select: { id: true } }),
    SITE: () => db.attendanceSite.findMany({ where: { id: { in: audience.ids } }, select: { id: true } }),
    ROLE: async () => ACCESS_ROLES.map((id) => ({ id }))
  };
  const found = new Set((await known[audience.kind]()).map((r) => r.id));
  if (!audience.ids.every((id) => found.has(id))) throw invalid();
}
export async function countHrAudience(audience: HrAudience): Promise<number> {
  const directory = await loadHrAudience(prisma);
  return directory.people.filter(hrAudienceTest(audience, directory)).length;
}
