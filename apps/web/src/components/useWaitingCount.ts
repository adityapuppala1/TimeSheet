/** The number on "Waiting for me" in the menu: the same sources as the page, from the same cached reads. */
import type { ApprovalDecision } from "../lib/my-approvals";
import { useApprovalSources } from "./useApprovalSources";
import { useTodoSources } from "./useTodoSources";

// Nothing is decided from a number.
const NO_ACTIONS = (_name: string, _decision: ApprovalDecision) => ({ approve: () => undefined, reject: () => undefined });
const NO_TIMESHEETS = { requestApprove: () => undefined, requestReject: () => undefined };

/** `known`: everything asked has answered. A part that is loading or failed must never read as nothing waiting. */
export function useWaitingCount(): { count: number; known: boolean; failed: boolean } {
  const decisions = useApprovalSources(NO_ACTIONS, NO_TIMESHEETS, { countOnly: true });
  const todos = useTodoSources({ countOnly: true });
  const all = [...decisions.sources, ...todos.sources];
  const failed = all.some((s) => s.error);
  return { count: all.reduce((n, s) => n + s.total, 0), known: !todos.checking && !failed && !all.some((s) => s.loading), failed };
}
