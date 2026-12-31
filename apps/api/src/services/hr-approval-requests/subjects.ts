/**
 * What an approval request is about, one small handler per chain kind (programme phase 2 D4). The engine locks the subject through
 * `lock`, writes the decision, then calls `settle` in the same transaction. A later phase adds its kind here.
 *
 * LOCK ORDER of the phase 2 writes, everywhere: HrPosition rows (id order), the HrDepartment row (a requisition submitted without a
 * position), the HrRequisition row, the HrApprovalRequest row, the HrCodeCounter row. Phase 3 goes on from the HrRequisition row with the HrJob row,
 * HrCandidate rows (id order), HrApplication rows, then the HrCodeCounter row. Phase 4 puts HrInterview or HrOffer after the application,
 * then the HrApprovalRequest row, HrPreJoiner, HrPosition and the HrCodeCounter row. With an accepted offer the HrPreJoiner row comes first:
 * a conversion, an erase and the filing of its letter start there. Phase 7: HrExpenseClaim rows (id order), HrApprovalRequest, HrExpenseBatch,
 * HrCodeCounter.
 */
import type { Prisma } from "@prisma/client";
import type { HrApprovalChainKind, HrmsModule } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { lockHrOffer } from "../hr-offers/access.js";
import { describeHrOffers, hrOfferWriters, seesHrOfferNotes, settleHrOfferApproval } from "../hr-offers/approval.js";
import { describeHrExpenses, lockHrExpenseClaim, settleHrExpenseApproval } from "../hr-expenses/approval.js";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";
import { hrToday, isHrPositionAvailable, lockHrPosition, positionNotAvailable } from "../hr-positions/position-shared.js";
import type { HrViewer } from "./views.js";

type Tx = Prisma.TransactionClient;

export type HrApprovalEnd = "APPROVED" | "REJECTED" | "WITHDRAWN";

export interface HrApprovalSubjectFacts {
  code: string;
  title: string;
  department: string | null;
  openings: number;
  /** EXPENSE: the claim's total. */
  amount?: { currency: string; value: string } | null;
}

export interface HrApprovalSubject {
  module: HrmsModule;
  noun: string;
  /** Where it is read and decided, and where the requester reads the outcome. */
  link: (subjectId: string) => string;
  /** The requester gets it back to correct: the notice says "was sent back", and why. Only where the requester is the one person told. */
  sentBack?: boolean;
  /** Locks the subject, before the request row. */
  lock: (tx: Tx, subjectId: string) => Promise<void>;
  /** The subject's own status once the request ended. May refuse, which undoes the decision. `byId`: who ended it, null for the worker. */
  settle: (tx: Tx, subjectId: string, end: HrApprovalEnd, byId: string | null) => Promise<void>;
  /** The person being replaced, who is never asked. The subject cannot change while its request is PENDING. */
  concerns: (db: Tx, subjectId: string) => Promise<string | null>;
  /** Everybody who wrote what is being decided: they are never asked either. Missing: only the requester did. */
  writers?: (db: Tx, subjectId: string) => Promise<string[]>;
  /** People besides hr:view, the requester and the approvers who may see it. */
  mayAlsoSee: (db: Tx, subjectId: string, personId: string) => Promise<boolean>;
  describe: (db: Tx, subjectIds: string[]) => Promise<Map<string, HrApprovalSubjectFacts>>;
  /** Whether this reader sees the notes others wrote on it. Missing: every reader does. */
  seesNotes?: (db: Tx, subjectId: string, viewer: HrViewer) => Promise<boolean>;
}

export async function departmentNames(db: Tx, ids: Iterable<string>): Promise<Map<string, string>> {
  const rows = await db.hrDepartment.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
  return new Map(rows.map((d) => [d.id, d.name]));
}

/** Locks a requisition, its position first. The position cannot change while the requisition is locked. */
export async function lockHrRequisition(tx: Tx, id: string) {
  const read = () => tx.hrRequisition.findUnique({ where: { id } });
  const before = await read();
  if (!before) return null;
  if (before.positionId !== null) await lockHrPosition(tx, before.positionId);
  await tx.$queryRaw`SELECT id FROM \`HrRequisition\` WHERE id = ${id} FOR UPDATE`;
  const row = await read();
  if (row && row.positionId !== before.positionId) throw hrOrgBusy();
  return row;
}

const requisition: HrApprovalSubject = {
  module: "hiring",
  noun: "Requisition",
  link: (id) => `/app/hiring/requisitions/${id}`,
  lock: async (tx, id) => {
    await lockHrRequisition(tx, id);
  },
  settle: async (tx, id, end) => {
    const row = await tx.hrRequisition.findUniqueOrThrow({ where: { id }, select: { positionId: true } });
    if (end === "APPROVED" && row.positionId !== null && !(await isHrPositionAvailable(tx, row.positionId))) throw positionNotAvailable();
    const status = { APPROVED: "APPROVED", REJECTED: "REJECTED", WITHDRAWN: "DRAFT" }[end];
    await tx.hrRequisition.update({ where: { id }, data: { status, openKey: end === "REJECTED" ? null : row.positionId, ...(end === "WITHDRAWN" ? { inBudget: null } : {}) }, select: { id: true } });
  },
  concerns: async (db, id) => (await db.hrRequisition.findUnique({ where: { id }, select: { replacesId: true } }))?.replacesId ?? null,
  mayAlsoSee: async (db, id, personId) => (await db.hrRequisition.count({ where: { id, hiringManagerId: personId } })) > 0,
  describe: async (db, ids) => {
    const rows = await db.hrRequisition.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, title: true, departmentId: true, openings: true } });
    const names = await departmentNames(db, rows.map((r) => r.departmentId));
    return new Map(rows.map((r) => [r.id, { code: r.code, title: r.title, department: names.get(r.departmentId) ?? null, openings: r.openings }]));
  }
};

const position: HrApprovalSubject = {
  module: "positions",
  noun: "Position",
  link: (id) => `/app/my-approvals?position=${id}`,
  lock: async (tx, id) => {
    await lockHrPosition(tx, id);
  },
  settle: async (tx, id, end) => {
    const data = end === "APPROVED" ? { status: "OPEN", vacantSince: hrToday() } : { status: "DRAFT" };
    await tx.hrPosition.update({ where: { id }, data, select: { id: true } });
  },
  concerns: async (db, id) => (await db.hrPosition.findUnique({ where: { id }, select: { replacementForId: true } }))?.replacementForId ?? null,
  mayAlsoSee: async () => false,
  describe: async (db, ids) => {
    const rows = await db.hrPosition.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, title: true, departmentId: true } });
    const names = await departmentNames(db, rows.map((r) => r.departmentId));
    return new Map(rows.map((r) => [r.id, { code: r.code, title: r.title, department: names.get(r.departmentId) ?? null, openings: 1 }]));
  }
};

/** Never the person it is for, only the designation: an approver may know them (phase 4 D20). */
const offer: HrApprovalSubject = {
  module: "hiring",
  noun: "Offer",
  link: (id) => `/app/hiring/offers/${id}`,
  lock: async (tx, id) => {
    await lockHrOffer(tx, id);
  },
  settle: (tx, id, end, byId) => settleHrOfferApproval(tx, id, end, byId),
  // Whoever prepared it may send it, never decide it, also when somebody else submitted it.
  concerns: async (db, id) => (await db.hrOffer.findUnique({ where: { id }, select: { preparedById: true } }))?.preparedById ?? null,
  writers: (db, id) => hrOfferWriters(db, id),
  mayAlsoSee: async (db, id, personId) => {
    const row = await db.hrOffer.findUnique({ where: { id }, select: { jobId: true } });
    return row !== null && (await db.hrJob.count({ where: { id: row.jobId, recruiterId: personId } })) > 0;
  },
  describe: (db, ids) => describeHrOffers(db, ids),
  seesNotes: (db, id, viewer) => seesHrOfferNotes(db, id, viewer)
};

/** Phase 7 D25. Its person is the requester, and nobody sends it for them. */
const expense: HrApprovalSubject = {
  module: "expenses",
  noun: "Expense claim",
  link: (id) => `/app/expenses/${id}`,
  sentBack: true,
  lock: (tx, id) => lockHrExpenseClaim(tx, id),
  settle: (tx, id, end) => settleHrExpenseApproval(tx, id, end),
  concerns: async () => null,
  mayAlsoSee: async () => false,
  describe: (db, ids) => describeHrExpenses(db, ids)
};

const SUBJECTS: Partial<Record<HrApprovalChainKind, HrApprovalSubject>> = {
  REQUISITION: requisition,
  POSITION: position,
  OFFER: offer,
  EXPENSE: expense
};

export function hrApprovalSubject(kind: string): HrApprovalSubject {
  const subject = SUBJECTS[kind as HrApprovalChainKind];
  if (!subject) throw new AppError(404, "This approval request was not found.", { code: "HR_APPROVAL_NOT_FOUND" });
  return subject;
}
