/**
 * The lists that serve several modules at once (approval requests, HR change requests, notices of either) say what a row is by
 * its kind. This maps each kind to its module in the shared access catalogue, so a row of a module the person has lost
 * is left out and can't be decided by its address.
 */
import type { HrApprovalChainKind, HrChangeKind } from "@timesheet/shared";
import type { RequestHandler } from "express";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { hasModule } from "./module-access.service.js";

type Actor = { id: string; deniedModules?: readonly string[] };

export const APPROVAL_KIND_MODULE: Record<HrApprovalChainKind, string> = {
  REQUISITION: "hiring.requisitions",
  POSITION: "organisation.positions",
  OFFER: "hiring.offers",
  EXPENSE: "expenses.claims",
  GOAL_CHANGE: "performance.team"
};

export const HR_CHANGE_MODULE: Record<HrChangeKind, string> = {
  PROFILE_SENSITIVE: "directory",
  PROBATION_EXTEND: "probation",
  PROBATION_TERMINATE: "probation",
  NOTICE_WAIVE: "exits.manage",
  LWD_CHANGE: "exits.manage",
  PAYROLL_REOPEN: "payroll.months",
  DOCUMENT_PURGE: "documents.files",
  FNF_SIGNOFF: "exits.manage",
  EXIT_INITIATE: "exits.manage",
  RETENTION_ERASE: "records.retention",
  JOINING_DETAILS: "onboarding.joiners",
  PAY_RECORD: "pay.records",
  PAY_ROUND: "pay.reviews",
  DOCUMENT_CHANGE: "documents.files"
};

const kindsOff = <K extends string>(map: Record<K, string>, actor: Actor | undefined): K[] => (Object.keys(map) as K[]).filter((kind) => !hasModule(actor, map[kind]));

export const approvalKindsOff = (actor: Actor | undefined): HrApprovalChainKind[] => kindsOff(APPROVAL_KIND_MODULE, actor);
export const hrChangeKindsOff = (actor: Actor | undefined): HrChangeKind[] => kindsOff(HR_CHANGE_MODULE, actor);

const offForRole = () => new AppError(403, "Your role can't use the module this request belongs to. Ask a super admin if you need it.", { code: "MODULE_OFF_FOR_ROLE" });

/** For /hr/approval-requests/:id. No query unless one of the kinds is off for the person. */
export const approvalKindOpen: RequestHandler = async (req, _res, next) => {
  const off = approvalKindsOff(req.user);
  if (off.length === 0) return next();
  const row = await prisma.hrApprovalRequest.findUnique({ where: { id: String(req.params.id) }, select: { kind: true } });
  next(row && (off as string[]).includes(row.kind) ? offForRole() : undefined);
};

/** For /hr/approvals/:id. A person can always follow and take back their own request. */
export const hrChangeKindOpen: RequestHandler = async (req, _res, next) => {
  const off = hrChangeKindsOff(req.user);
  if (off.length === 0) return next();
  const row = await prisma.hrChangeRequest.findUnique({ where: { id: String(req.params.id) }, select: { kind: true, makerId: true } });
  next(row && row.makerId !== req.user!.id && off.includes(row.kind) ? offForRole() : undefined);
};
