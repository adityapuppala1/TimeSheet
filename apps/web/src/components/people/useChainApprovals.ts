/** My approvals' position and hiring requests: one read of the approval inbox, shown as two sources. */
import { useQuery, type QueryKey } from "@tanstack/react-query";
import { HR_EXPENSE_IN_BUDGET_LABELS, type HrApprovalChainKind, type HrApprovalInboxItem } from "@timesheet/shared";
import { listRead, servesApprovals, type ApprovalDecision, type ApprovalRow, type ApprovalSource, type ApprovalType } from "../../lib/my-approvals";
import { runInBackground } from "../../lib/run-in-background";
import { money } from "../../lib/hr-support";
import { useHiringAccess } from "../../lib/use-hiring";
import { HR_EXPENSES_KEY } from "../../services/hr-expenses-api";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_OFFERS_KEY } from "../../services/hr-offers-api";
import { HR_APPROVAL_INBOX_KEY, HR_POSITIONS_KEY, HR_REQUISITIONS_KEY, hrApprovalRequestsApi } from "../../services/hr-positions-api";
import { useAuthStore } from "../../store/auth";

type Actions = (name: string, decision: ApprovalDecision) => { approve: () => void; reject: () => void };

const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

interface ChainWords {
  type: ApprovalType;
  /** What the decision is about, in the confirm dialog. */
  what: string;
  /** Where the row opens. */
  page?: (id: string) => string;
  details: (r: HrApprovalInboxItem) => ApprovalRow["details"];
  /** Extra lists to refresh after a decision. */
  refresh: QueryKey[];
}
const openings = (n: number) => `${n} ${n === 1 ? "opening" : "openings"}`;
/** Null: not told to this reader. */
const budget = (r: HrApprovalInboxItem) => r.inBudget !== null && (r.inBudget ? "In budget" : "Not in budget");

/** One entry per kind, in the order of the tabs. A goal change is decided by the reviewer, never by a chain, so it has none. */
const CHAINS: Partial<Record<HrApprovalChainKind, ChainWords>> = {
  REQUISITION: { type: "requisition", what: "Hiring request", page: (id) => `/app/hiring/requisitions/${id}`, details: (r) => [r.department, openings(r.openings), budget(r)], refresh: [HR_REQUISITIONS_KEY, HR_POSITIONS_KEY] },
  // Opens over this page: whoever is asked may read it, but the Organisation page needs hr:view.
  POSITION: { type: "position", what: "Position request", page: (id) => `/app/my-approvals?position=${id}`, details: (r) => [r.department, budget(r)], refresh: [HR_REQUISITIONS_KEY, HR_POSITIONS_KEY] },
  OFFER: { type: "offer", what: "Offer", page: (id) => `/app/hiring/offers/${id}`, details: (r) => [r.department, budget(r)], refresh: [HR_OFFERS_KEY] },
  EXPENSE: { type: "expense", what: "Expense claim", page: (id) => `/app/expenses/${id}`, details: (r) => [r.department, r.amount && money(r.amount.value, r.amount.currency), r.inBudget === false && HR_EXPENSE_IN_BUDGET_LABELS.no], refresh: [HR_EXPENSES_KEY] }
};

function chainRow(r: HrApprovalInboxItem, words: ChainWords, actions: Actions): ApprovalRow {
  const name = r.requestedBy?.name ?? "Someone";
  return {
    key: `chain-${r.requestId}`,
    type: words.type,
    name,
    subject: `${r.code}, ${r.title}`,
    since: r.since,
    details: [...words.details(r), r.dueAt && `Due ${shortDay(r.dueAt)}`],
    open: words.page?.(encodeURIComponent(r.subjectId)),
    ...actions(name, {
      what: words.what,
      run: (decision, note) => hrApprovalRequestsApi.decide(r.requestId, { stepId: r.stepId, decision, note }),
      refresh: [HR_APPROVAL_INBOX_KEY, ...words.refresh]
    })
  };
}

/** Anyone can be asked, whatever their role. A failure shows once; a kind with nothing waiting is left out. */
export function useChainApprovals(countOnly = false): (actions: Actions) => ApprovalSource[] {
  const user = useAuthStore((s) => s.user);
  const waiting = useHiringAccess().data?.waiting ?? 0;
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  // Somebody who approves nothing by role is asked only when the server counts a request as theirs.
  const enabled = Boolean(user) && (waiting > 0 || (entitled && servesApprovals(user)));
  const inbox = useQuery({ queryKey: HR_APPROVAL_INBOX_KEY, queryFn: hrApprovalRequestsApi.inbox, enabled, ...listRead(countOnly) });

  return (actions) => {
    if (!enabled) return [];
    const base = { loading: false, error: null, retry: () => runInBackground(inbox.refetch()), moreAt: "/app/hiring/requisitions" };
    if (inbox.isLoading && waiting > 0) return [{ ...base, type: "requisition", rows: [], total: 0, loading: true }];
    if (inbox.isError) return [{ ...base, type: "requisition", rows: [], total: 0, error: inbox.error ?? true }];
    const items = inbox.data?.items ?? [];
    const extra = Math.max(0, (inbox.data?.total ?? 0) - items.length);
    // The server lists a page of rows and counts them all; the rest are counted with the hiring requests.
    return Object.entries(CHAINS)
      .map(([kind, words]) => {
        const rows = items.filter((r) => r.kind === kind).map((r) => chainRow(r, words, actions));
        return { ...base, type: words.type, rows, total: rows.length + (kind === "REQUISITION" ? extra : 0) };
      })
      .filter((s) => s.total > 0);
  };
}
