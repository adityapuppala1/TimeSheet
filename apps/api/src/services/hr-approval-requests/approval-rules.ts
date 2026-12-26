/** Approval request rules without a database (programme phase 2 D5, D6). */
import type { HrApprovalStepStatus } from "@timesheet/shared";

export interface HrApprovalStepState {
  id: string;
  sortOrder: number;
  personId: string | null;
  status: HrApprovalStepStatus | (string & {});
  escalateAfterDays: number;
}

const DAY_MS = 86_400_000;

export const approvedBy = (steps: readonly HrApprovalStepState[]) => new Set(steps.filter((s) => s.status === "APPROVED").map((s) => s.personId));

/**
 * What follows once no step is PENDING: `skip` the next steps whose person already approved, then `ask` the first one left.
 * `ask` is null when the chain is finished.
 */
export function nextHrApprovalStep<T extends HrApprovalStepState>(steps: readonly T[]): { skip: T[]; ask: T | null } {
  const approved = approvedBy(steps);
  const waiting = steps.filter((s) => s.status === "WAITING").sort((a, b) => a.sortOrder - b.sortOrder);
  const first = waiting.findIndex((s) => !approved.has(s.personId));
  if (first === -1) return { skip: waiting, ask: null };
  return { skip: waiting.slice(0, first), ask: waiting[first] };
}

export interface HrApprovalParties {
  requestedById: string;
  submittedById: string;
  fallbackId: string | null;
  /** The person being replaced, where the caller has looked it up. */
  concernsId?: string | null;
  /** Everybody who wrote what is being decided, where the subject knows them. */
  writerIds?: readonly string[];
}

/** The person it is for, the one who sent it, the one being replaced and whoever wrote it may not decide a request. */
export const isHrApprovalParty = (r: Omit<HrApprovalParties, "fallbackId">, id: string) => id === r.requestedById || id === r.submittedById || id === r.concernsId || (r.writerIds ?? []).includes(id);

/** When a step just asked of `personId` goes to the fallback. null when there is nobody else to go to. */
export function hrApprovalDueAt(r: HrApprovalParties, personId: string, days: number, now: Date): Date | null {
  if (r.fallbackId === null || r.fallbackId === personId || isHrApprovalParty(r, r.fallbackId)) return null;
  return new Date(now.getTime() + days * DAY_MS);
}
