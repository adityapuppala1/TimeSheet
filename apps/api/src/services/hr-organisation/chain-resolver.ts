/**
 * Who an approval chain would ask (programme phase 1 D6). Pure: the facts are loaded by approval-chains.service.ts, so the
 * request engine (phase 2) and the settings page's test panel use the same rules.
 *
 *   - a step whose condition fails is SKIP_CONDITION;
 *   - a person already asked is SKIP_REPEAT;
 *   - nobody found, an inactive person, or the requester themselves goes to FALLBACK. Nobody approves their own request.
 *
 * `blocked`: a step needs the fallback and it cannot decide (missing, inactive or the requester), or no step asks anyone.
 */
import type { HrChainApprover, HrChainOutcome, HrChainStep } from "@timesheet/shared";

export interface HrChainFacts {
  requesterId: string;
  inBudget: boolean;
  managerId: string | null;
  /** The head of the request's department (the requester's when it names none), else the nearest ancestor's. */
  departmentHeadId: string | null;
  /** Active hr:approve holders, in the order to try them. */
  hrApproverIds: readonly string[];
  /** Is this an active human account who may decide the request? */
  isActive: (id: string) => boolean;
}

export interface HrResolvedStep {
  approver: HrChainApprover;
  outcome: HrChainOutcome;
  /** null when the step was skipped by its condition, or when a needed fallback cannot decide. */
  personId: string | null;
}

function approverOf(step: HrChainStep, facts: HrChainFacts): string | null {
  switch (step.approver) {
    case "REPORTING_MANAGER":
      return facts.managerId;
    case "DEPARTMENT_HEAD":
      return facts.departmentHeadId;
    case "HR_APPROVER":
      return facts.hrApproverIds.find((id) => id !== facts.requesterId) ?? null;
    case "PERSON":
      return step.personId;
  }
}

export function resolveHrApprovalChain(
  chain: { steps: readonly HrChainStep[]; fallbackId: string | null },
  facts: HrChainFacts
): { steps: HrResolvedStep[]; blocked: boolean } {
  const mayDecide = (id: string | null): id is string => id !== null && id !== facts.requesterId && facts.isActive(id);
  const asked = new Set<string>();
  let noFallback = false;
  const steps = chain.steps.map((step): HrResolvedStep => {
    const { approver } = step;
    if (step.condition === "NOT_IN_BUDGET" && facts.inBudget) return { approver, outcome: "SKIP_CONDITION", personId: null };
    const found = approverOf(step, facts);
    const direct = mayDecide(found);
    const personId = direct ? found : chain.fallbackId;
    if (!mayDecide(personId)) {
      noFallback = true;
      return { approver, outcome: "FALLBACK", personId: null };
    }
    if (asked.has(personId)) return { approver, outcome: "SKIP_REPEAT", personId };
    asked.add(personId);
    return { approver, outcome: direct ? "ASK" : "FALLBACK", personId };
  });
  return { steps, blocked: noFallback || asked.size === 0 };
}
