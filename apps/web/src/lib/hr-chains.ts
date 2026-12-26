/** Pure helpers for the approval chain editor. */
import {
  hrApprovalChainInputSchema,
  type HrApprovalChainInput,
  type HrApprovalChainView,
  type HrChainApprover,
  type HrChainCondition,
  type HrChainOutcome
} from "@timesheet/shared";

export const HR_APPROVER_LABELS: Record<HrChainApprover, string> = {
  REPORTING_MANAGER: "Reporting manager",
  DEPARTMENT_HEAD: "Department head",
  HR_APPROVER: "HR approver",
  PERSON: "A named person"
};

export const HR_CONDITION_LABELS: Record<HrChainCondition, string> = {
  ALWAYS: "Always",
  NOT_IN_BUDGET: "Only when not in budget"
};

export const HR_OUTCOME_LABELS: Record<HrChainOutcome, string> = {
  ASK: "Asked",
  FALLBACK: "Goes to the fallback person",
  SKIP_CONDITION: "Skipped: the condition is not met",
  SKIP_REPEAT: "Skipped: already asked"
};

export interface StepDraft {
  /** Stable list key; never sent. */
  uid: string;
  approver: HrChainApprover;
  person: { id: string; name: string } | null;
  condition: HrChainCondition;
  days: string;
}

export interface ChainDraft {
  steps: StepDraft[];
  fallback: { id: string; name: string } | null;
}

export function toChainDraft(v: HrApprovalChainView): ChainDraft {
  return {
    steps: v.steps.map((s, i) => ({
      uid: `${v.kind}-${i}`,
      approver: s.approver,
      person: s.personId ? { id: s.personId, name: s.person?.name ?? "Unknown person" } : null,
      condition: s.condition,
      days: String(s.escalateAfterDays)
    })),
    fallback: v.fallback ? { id: v.fallback.id, name: v.fallback.name } : null
  };
}

export function moveStep<T>(steps: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  const next = [...steps];
  if (index >= 0 && index < next.length && to >= 0 && to < next.length) [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export function parseChainDraft(d: ChainDraft): { input: HrApprovalChainInput | null; problem: string | null } {
  if (!d.fallback) return { input: null, problem: "Choose who decides when a step finds nobody." };
  const parsed = hrApprovalChainInputSchema.safeParse({
    steps: d.steps.map((s) => ({
      approver: s.approver,
      personId: s.approver === "PERSON" ? (s.person?.id ?? null) : null,
      condition: s.condition,
      escalateAfterDays: /^\d+$/.test(s.days.trim()) ? Number(s.days.trim()) : 0
    })),
    fallbackId: d.fallback.id
  });
  if (parsed.success) return { input: parsed.data, problem: null };
  const issue = parsed.error.issues[0];
  const step = issue?.path[0] === "steps" && typeof issue.path[1] === "number" ? `Step ${issue.path[1] + 1}: ` : "";
  return { input: null, problem: `${step}${issue?.message ?? "Check the chain."}` };
}
