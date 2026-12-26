/** Approval requests as the API shows them (programme phase 2 D4, D5). */
import type { Prisma } from "@prisma/client";
import type { HrApprovalChainKind, HrApprovalRequestStatus, HrApprovalRequestView, HrApprovalStepStatus, HrChainApprover, HrChainOutcome, HrOrgPerson } from "@timesheet/shared";
import { permissions } from "@timesheet/shared";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrApprovalSubject } from "./subjects.js";

type Tx = Prisma.TransactionClient;

export interface HrViewer {
  id: string;
  /** The ACTIVE role, as hrActorOf hands it over. Only canChangeHrSettings reads it; without it the answer is no. */
  role?: string;
  permissions: readonly string[];
  /** What the active role has lost, as hrActorOf hands it over. Without it nothing is off (workers, exports, tests). */
  deniedModules?: readonly string[];
}
export const may = (viewer: Pick<HrViewer, "permissions">, key: string) => viewer.permissions.includes(key);

export type RequestRow = Prisma.HrApprovalRequestGetPayload<object>;
export type StepRow = Prisma.HrApprovalStepGetPayload<object>;

/** Withdrawing: the requester, or HR. Positions are HR's own, so the requester of one holds hr:manage or has lost it. An expense claim is only its person's. */
const mayWithdraw = (r: RequestRow, viewer: HrViewer) => (r.kind !== "EXPENSE" && may(viewer, permissions.HR_MANAGE)) || (r.kind !== "POSITION" && r.requestedById === viewer.id);

export function hrApprovalViewOf(r: RequestRow, steps: readonly StepRow[], people: ReadonlyMap<string, HrOrgPerson>, viewer: HrViewer, moduleOn: boolean): HrApprovalRequestView {
  const pending = r.status === "PENDING";
  const sorted = steps.filter((s) => s.requestId === r.id).sort((a, b) => a.sortOrder - b.sortOrder);
  return {
    id: r.id,
    kind: r.kind as HrApprovalChainKind,
    status: r.status as HrApprovalRequestStatus,
    requestedBy: hrOrgPersonOf(people, r.requestedById),
    requestedAt: r.createdAt.toISOString(),
    inBudget: hidesBudget(r, viewer) ? null : r.inBudget,
    steps: sorted.map((s) => ({
      id: s.id,
      approver: s.approver as HrChainApprover,
      outcome: s.outcome as HrChainOutcome,
      person: hrOrgPersonOf(people, s.personId),
      status: s.status as HrApprovalStepStatus,
      dueAt: s.dueAt?.toISOString() ?? null,
      movedFrom: hrOrgPersonOf(people, s.movedFromId),
      decidedAt: s.decidedAt?.toISOString() ?? null,
      note: s.note
    })),
    can: {
      decide: pending && sorted.some((s) => s.status === "PENDING" && s.personId === viewer.id),
      withdraw: pending && mayWithdraw(r, viewer),
      reassign: pending && moduleOn && may(viewer, permissions.HR_CONFIG)
    }
  };
}

/**
 * The answer to "is it in budget" of an expense claim also says whether the project's budget still holds. Asked again with other amounts,
 * it would tell the claimant how much money the project has left, so they never get it.
 */
const hidesBudget = (r: RequestRow, viewer: HrViewer) => r.kind === "EXPENSE" && r.requestedById === viewer.id;

/** The latest request of one subject. */
export async function latestHrApproval(db: Tx, kind: HrApprovalChainKind, subjectId: string, viewer: HrViewer, moduleOn: boolean): Promise<HrApprovalRequestView | null> {
  const request = await db.hrApprovalRequest.findFirst({ where: { kind, subjectId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  return request && loadHrApprovalView(db, request, viewer, moduleOn);
}

export async function loadHrApprovalView(db: Tx, request: RequestRow, viewer: HrViewer, moduleOn: boolean): Promise<HrApprovalRequestView> {
  const steps = await db.hrApprovalStep.findMany({ where: { requestId: request.id } });
  const people = await loadHrOrgPeople(db, [request.requestedById, ...steps.flatMap((s) => [s.personId, s.movedFromId])]);
  const sees = hrApprovalSubject(request.kind).seesNotes;
  const all = sees === undefined || (await sees(db, request.subjectId, viewer));
  return hrApprovalViewOf(request, all ? steps : steps.map((s) => (s.personId === viewer.id ? s : { ...s, note: null })), people, viewer, moduleOn);
}

/** Steps that asked this person, now or earlier. One whose turn never came does not count. */
export const askedOf = (personId: string) => ({ askedAt: { not: null }, OR: [{ personId }, { movedFromId: personId }] });

/** The subjects of a kind whose approval asked this person (D3). */
export async function hrSubjectsAskedOf(db: Tx, kind: HrApprovalChainKind, personId: string): Promise<string[]> {
  const steps = await db.hrApprovalStep.findMany({ where: askedOf(personId), select: { requestId: true } });
  if (steps.length === 0) return [];
  const requests = await db.hrApprovalRequest.findMany({ where: { kind, id: { in: steps.map((s) => s.requestId) } }, select: { subjectId: true } });
  return [...new Set(requests.map((r) => r.subjectId))];
}

/** Of these subjects, the ones whose LATEST request asked this person. An earlier one that was taken back or refused no longer counts. */
export async function hrSubjectsLastAskedOf(db: Tx, kind: HrApprovalChainKind, personId: string, subjectIds: readonly string[]): Promise<string[]> {
  if (subjectIds.length === 0) return [];
  const asked = new Set((await db.hrApprovalStep.findMany({ where: askedOf(personId), select: { requestId: true } })).map((s) => s.requestId));
  if (asked.size === 0) return [];
  const requests = await db.hrApprovalRequest.findMany({ where: { kind, subjectId: { in: [...subjectIds] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, subjectId: true } });
  // In time order, so the last one written for a subject is its latest.
  const latest = new Map(requests.map((r) => [r.subjectId, r.id]));
  return [...latest].flatMap(([subjectId, requestId]) => (asked.has(requestId) ? [subjectId] : []));
}
