/**
 * Who may do what with requisitions (programme phase 2 D3). They are open to people without any hr:* key, by relation:
 *   raise: hr:manage, or an active person with an active direct report, or the head of a live department;
 *   see:   hr:view, the requester, the hiring manager, whoever its approval asked, and a recruiter once it is approved and names
 *          them or nobody (phase 3). Everyone else gets the 404 of an unknown id.
 */
import type { Prisma } from "@prisma/client";
import { permissions, type HrHiringAccess, type HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { countHrApprovalsWaiting } from "../hr-approval-requests/approval-requests.service.js";
import { hrSubjectsAskedOf, may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrReferralJobsWhere, visibleHrJobs } from "../hr-hiring/access.js";
import { openableHrRequisitions } from "../hr-hiring/jobs.service.js";
import { hrInterviewerFacts } from "../hr-interviews/feedback.service.js";
import { visibleHrOffers } from "../hr-offers/access.js";
import { hrDepartmentIdOfText } from "../hr-organisation/approval-chains.service.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { getHrmsStatusCached } from "../hrms-settings.service.js";

const forbidden = () => new AppError(403, "Forbidden");

export async function canRaiseHrRequisitions(viewer: HrViewer): Promise<boolean> {
  if ((await prisma.user.count({ where: { id: viewer.id, ...HR_ORG_PERSON_WHERE } })) === 0) return false;
  if (may(viewer, permissions.HR_MANAGE)) return true;
  const [reports, departments] = await Promise.all([
    prisma.user.count({ where: { managerId: viewer.id, ...HR_ORG_PERSON_WHERE } }),
    prisma.hrDepartment.count({ where: { headId: viewer.id, archivedAt: null } })
  ]);
  return reports > 0 || departments > 0;
}

export async function assertCanRaiseHrRequisitions(viewer: HrViewer): Promise<void> {
  if (!(await canRaiseHrRequisitions(viewer))) throw forbidden();
}

/** The requisitions this person may see, as a filter. */
export async function visibleHrRequisitions(viewer: HrViewer): Promise<Prisma.HrRequisitionWhereInput> {
  if (may(viewer, permissions.HR_VIEW)) return {};
  const asked = await hrSubjectsAskedOf(prisma, "REQUISITION", viewer.id);
  return { OR: [{ requestedById: viewer.id }, { hiringManagerId: viewer.id }, { id: { in: asked } }, openableHrRequisitions(viewer)] };
}

/** The positions someone may name on a requisition. Without hr:view: in a department they head or belong to, or reporting to them. */
export async function hrPositionScope(viewer: HrViewer): Promise<Prisma.HrPositionWhereInput> {
  if (may(viewer, permissions.HR_VIEW)) return {};
  const [person, headed, held] = await Promise.all([
    prisma.user.findUnique({ where: { id: viewer.id }, select: { department: true } }),
    prisma.hrDepartment.findMany({ where: { headId: viewer.id, archivedAt: null }, select: { id: true } }),
    prisma.hrPosition.findMany({ where: { holderId: viewer.id }, select: { id: true } })
  ]);
  const own = await hrDepartmentIdOfText(prisma, person?.department ?? null);
  const departments = [...headed.map((d) => d.id), ...(own === null ? [] : [own])];
  return { OR: [{ departmentId: { in: departments } }, { reportsToId: { in: held.map((p) => p.id) } }] };
}

export async function getHrHiringAccess(viewer: HrViewer): Promise<HrHiringAccess> {
  const [status, canRaise, waiting, visible, person] = await Promise.all([
    getHrmsStatusCached(),
    canRaiseHrRequisitions(viewer),
    countHrApprovalsWaiting(viewer.id),
    visibleHrRequisitions(viewer),
    prisma.user.count({ where: { id: viewer.id, ...HR_ORG_PERSON_WHERE } })
  ]);
  const recruits = may(viewer, permissions.HR_HIRING);
  return {
    hiring: status.enabled.hiring,
    positions: status.enabled.positions,
    canRaise,
    seesAll: may(viewer, permissions.HR_VIEW),
    hasAny: (await prisma.hrRequisition.count({ where: visible })) > 0,
    waiting,
    recruits,
    jobs: recruits || may(viewer, permissions.HR_VIEW) || (await prisma.hrJob.count({ where: visibleHrJobs(viewer) })) > 0,
    refer: status.enabled.hiring && person > 0 && (await prisma.hrJob.count({ where: hrReferralJobsWhere() })) > 0,
    ...(await hrInterviewerFacts(viewer)),
    offers: recruits || may(viewer, permissions.HR_VIEW) || (await prisma.hrOffer.count({ where: await visibleHrOffers(viewer) })) > 0
  };
}

const PEOPLE_MAX = 10;

/** Names only, for the hiring manager and the replaced person. Wildcards are dropped, so "%%" does not list everyone. */
export async function searchHrHiringPeople(query: string): Promise<{ items: HrOrgPerson[] }> {
  const q = query.replace(/[%_\\]/g, "").trim();
  if (q.length < 2) return { items: [] };
  const rows = await prisma.user.findMany({
    where: { ...HR_ORG_PERSON_WHERE, name: { contains: q } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: PEOPLE_MAX,
    select: { id: true, name: true, avatarUrl: true }
  });
  return { items: rows.map((r) => ({ ...r, active: true })) };
}
