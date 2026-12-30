/**
 * Choosing somebody on the salary screens: for whoever holds one of the five rights, also without the People directory (hr:view). It says
 * who there is and no more: no pay, no state, no address. Whom it finds is whom something can be entered about (items.ts, setup.ts).
 */
import { HR_SALARY_PICK_PAGE, hrSalaryPickQuerySchema, hrSalaryRights, type HrSalaryPage, type HrSalaryPick, type HrSalaryRightPick } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { requireRight, superAdminOnly } from "./access.js";
import { pageOf, type SalaryActor } from "./core.js";

const erasedIds = async (): Promise<string[]> => (await prisma.hrRetentionCase.findMany({ where: { lastErasedAt: { not: null }, subjectUserId: { not: null } }, select: { subjectUserId: true } })).map((r) => r.subjectUserId!);

/** The database reads these as "anything" or as an escape. Here they are the letters that were typed, as in EMP_012. */
const named = (q: string) => {
  const wanted = q.replace(/[\\%_]/g, "\\$&");
  return [{ name: { contains: wanted } }, { employeeCode: { contains: wanted } }];
};

export async function findSalaryPeople(actor: SalaryActor, query: unknown): Promise<HrSalaryPage<HrSalaryPick>> {
  await requireRight(actor, ...hrSalaryRights);
  const { q, page: pageText } = hrSalaryPickQuerySchema.parse(query);
  const page = pageOf(pageText);
  const where = { AND: [EMPLOYEE_WHERE, { deletedAt: null, id: { notIn: [actor.id, ...(await erasedIds())] }, OR: named(q) }] };
  const [total, people] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, select: { id: true, name: true, employeeCode: true, designation: true }, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * HR_SALARY_PICK_PAGE, take: HR_SALARY_PICK_PAGE })
  ]);
  return { items: people.map((p) => ({ id: p.id, name: p.name, employeeCode: p.employeeCode, jobTitle: p.designation })), total, page };
}

/** Whom a super admin can give a right: every active person but themselves. An outside payroll accountant has an External account, so those are here too, and marked. */
export async function findSalaryRightHolders(actor: SalaryActor, query: unknown): Promise<HrSalaryPage<HrSalaryRightPick>> {
  superAdminOnly(actor);
  const { q, page: pageText } = hrSalaryPickQuerySchema.parse(query);
  const page = pageOf(pageText);
  const where = { AND: [HR_ORG_PERSON_WHERE, { id: { not: actor.id }, OR: named(q) }] };
  const [total, people] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, select: { id: true, name: true, employeeCode: true, designation: true, accountType: true }, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * HR_SALARY_PICK_PAGE, take: HR_SALARY_PICK_PAGE })
  ]);
  return { items: people.map((p) => ({ id: p.id, name: p.name, employeeCode: p.employeeCode, jobTitle: p.designation, external: p.accountType === "EXTERNAL" })), total, page };
}
