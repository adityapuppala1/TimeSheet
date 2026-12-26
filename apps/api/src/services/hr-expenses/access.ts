/**
 * Who sees an expense claim (programme phase 7 D26): its person; hr:view; whoever its latest approval asked, while it is not a
 * draft; the payers once it is approved.
 * Anyone else gets the 404 of an unknown id. Only its person changes it, hr:manage does not.
 */
import type { Prisma } from "@prisma/client";
import { permissions, type HrExpenseSettingsInput, type HrExpenseStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrSubjectsLastAskedOf, may } from "../hr-approval-requests/views.js";
import { getHrExpenseSettings, isHrExpensePayer } from "./settings.js";

type Tx = Prisma.TransactionClient;
export type HrExpenseClaimRecord = Prisma.HrExpenseClaimGetPayload<object>;

export const claimNotFound = () => new AppError(404, "This expense claim was not found.", { code: "HR_EXPENSE_NOT_FOUND" });
export const claimForbidden = () => new AppError(403, "Forbidden");
export const claimInvalid = (message: string) => new AppError(422, message, { code: "HR_EXPENSE_INVALID" });
export const claimChanged = () => new AppError(409, "This claim has changed. Load the latest, then try again.", { code: "HR_EXPENSE_CHANGED" });
export const ownClaim = () => new AppError(409, "This is your own claim. Another person has to pay it or send it back.", { code: "HR_EXPENSE_OWN_CLAIM" });
export const ownApproval = (codes: readonly string[]) => new AppError(409, `You approved ${codes.join(", ")}, so another person has to pay it.`, { code: "HR_EXPENSE_OWN_APPROVAL" });
export const claimBatched = () => new AppError(409, "This claim is in a payment batch already.", { code: "HR_EXPENSE_BATCHED" });
export const claimState = (message: string) => new AppError(409, message, { code: "HR_EXPENSE_STATE" });

/** Sent, and not rejected: it counts against limits and as "the same" for others. */
export const HR_EXPENSE_LIVE = ["PENDING", "APPROVED", "PAID"] as const satisfies readonly HrExpenseStatus[];
export const HR_EXPENSE_ACCEPTED = ["APPROVED", "PAID"] as const satisfies readonly HrExpenseStatus[];
export const isEditable = (status: string) => status === "DRAFT" || status === "REJECTED";
export const isAccepted = (status: string) => (HR_EXPENSE_ACCEPTED as readonly string[]).includes(status);

export interface ClaimViewer {
  actor: HrHiringActor;
  seesAll: boolean;
  pays: boolean;
}
export async function claimViewerOf(actor: HrHiringActor, settings?: HrExpenseSettingsInput): Promise<ClaimViewer> {
  return { actor, seesAll: may(actor, permissions.HR_VIEW), pays: isHrExpensePayer(actor, settings ?? (await getHrExpenseSettings())) };
}

/** Of these claims, the ones this person may see. */
export async function visibleClaims<T extends Pick<HrExpenseClaimRecord, "id" | "personId" | "status">>(db: Tx, { actor, seesAll, pays }: ClaimViewer, claims: readonly T[]): Promise<T[]> {
  if (seesAll || claims.length === 0) return [...claims];
  const byRole = (c: T) => c.personId === actor.id || (pays && isAccepted(c.status));
  // A draft is its person's alone again, whoever was asked before it was taken back.
  const others = claims.filter((c) => !byRole(c) && c.status !== "DRAFT").map((c) => c.id);
  const asked = new Set(await hrSubjectsLastAskedOf(db, "EXPENSE", actor.id, others));
  return claims.filter((c) => byRole(c) || asked.has(c.id));
}

export async function loadClaimFor(viewer: ClaimViewer, id: string, db: Tx = prisma): Promise<HrExpenseClaimRecord> {
  const row = await db.hrExpenseClaim.findUnique({ where: { id } });
  if (!row || (await visibleClaims(db, viewer, [row])).length === 0) throw claimNotFound();
  return row;
}

/** Their own claim: others who may see it get 403, everybody else the 404. */
export async function loadOwnClaim(actor: HrHiringActor, id: string): Promise<HrExpenseClaimRecord> {
  const row = await loadClaimFor(await claimViewerOf(actor), id);
  if (row.personId !== actor.id) throw claimForbidden();
  return row;
}

/** Claim rows, always in id order (D28), before anything else of theirs. */
export async function lockHrExpenseClaims(tx: Tx, ids: readonly string[]): Promise<HrExpenseClaimRecord[]> {
  const rows: HrExpenseClaimRecord[] = [];
  for (const id of [...ids].sort()) {
    await tx.$queryRaw`SELECT id FROM \`HrExpenseClaim\` WHERE id = ${id} FOR UPDATE`;
    const row = await tx.hrExpenseClaim.findUnique({ where: { id } });
    if (row) rows.push(row);
  }
  return rows;
}

/** The person's own claim, locked, at the version they were looking at. */
export async function lockOwnClaim(tx: Tx, actor: HrHiringActor, id: string, version?: number): Promise<HrExpenseClaimRecord> {
  const [row] = await lockHrExpenseClaims(tx, [id]);
  if (row?.personId !== actor.id) throw claimNotFound();
  if (version !== undefined && row.version !== version) throw claimChanged();
  return row;
}
