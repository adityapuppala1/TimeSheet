/**
 * Approvals on a phone (My approvals): one list, chips by kind, a row opens what is needed to decide. Timesheets can also be
 * chosen several at once, through the same bulk route and limit as Timesheet approvals.
 */
import { ArrowUpRight, Check, FileText, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { APPROVAL_TYPE_LABELS, waitingLabel, type ApprovalRow, type ApprovalSource, type ApprovalTab } from "../../../lib/my-approvals";
import { serverMessage } from "../../../lib/payroll";
import { markLabels, type ReviewMarks } from "../../../lib/review-marks";
import { useFaceStatus } from "../../../lib/use-face-status";
import { LeaversLine } from "../../exit-work/LeaversLine";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Chips, Note, PhoneHead, Pill, SectionLink } from "../kit";
import { ChoiceFoot } from "./ChoiceFoot";
import { PickRow } from "./PickRow";
import { timesheetId as idOf, type TimesheetChoice } from "./useTimesheetChoice";

interface Props {
  tabs: ApprovalTab[];
  filter: string;
  onFilter: (value: string) => void;
  rows: ApprovalRow[];
  failed: ApprovalSource[];
  loading: boolean;
  more: ApprovalSource[];
  busy: boolean;
  delegateTo?: string;
  /** The page's, so that it outlives this layout. */
  choice: TimesheetChoice;
}

const marksOf = (row: ApprovalRow): ReviewMarks => ({ flags: (row.flags ?? []).filter((f): f is string => Boolean(f)), unknown: Boolean(row.flagsUnknown) });
const labelsOf = (row: ApprovalRow) => markLabels(marksOf(row));
const subjectOf = (row: ApprovalRow) => `${APPROVAL_TYPE_LABELS[row.type]}, ${row.subject}`;

/** Which rows may be swiped: not an offer (it is a salary), and not a timesheet while approving asks for an identity check. */
export function maySwipe(row: ApprovalRow, face: { requiredForApproval: boolean } | undefined): boolean {
  if (row.type === "offer") return false;
  return row.type !== "timesheet" || face?.requiredForApproval === false;
}

export function PhoneApprovals(p: Readonly<Props>) {
  // The key, not the row: what is known of a row can still grow while its sheet is open (who else is off that week).
  const [open, setOpen] = useState<string | null>(null);
  const face = useFaceStatus().data;
  const sheets = p.rows.filter((r) => r.type === "timesheet");
  const { selected, toggle } = p.choice;
  const busy = p.busy || p.choice.pending;
  const waiting = p.tabs[0]?.count ?? 0;
  const count = p.loading ? undefined : `${waiting} waiting`;

  return (
    <div className="tm-page">
      <PhoneHead title="Approvals" text={count} end={p.delegateTo && <SectionLink to={p.delegateTo}>Delegate</SectionLink>} />
      <LeaversLine />
      <Chips label="Kind" value={p.filter} onChange={p.onFilter} options={p.tabs.map((t) => ({ value: t.value, label: t.label, count: t.count }))} />
      <div aria-live="polite" className="tm-page">
        {p.failed.map((s) => (
          <Note key={s.type} tone="bad" action={<button type="button" className="focus-ring" aria-label={`Try again: ${APPROVAL_TYPE_LABELS[s.type]}`} onClick={s.retry}>Retry</button>}>
            {`${APPROVAL_TYPE_LABELS[s.type]} requests could not be loaded. ${serverMessage(s.error, "")}`.trim()}
          </Note>
        ))}
        {p.rows.length > 0 && (
          <ul className="tm-rows" aria-label="Waiting for your decision">
            {p.rows.map((r) => (
              <Waiting key={r.key} row={r} approve={selected.size === 0 && maySwipe(r, face) ? r.approve : undefined} onOpen={() => setOpen(r.key)} selected={selected} busy={busy} onToggle={toggle} />
            ))}
          </ul>
        )}
        {p.loading && <div className="grid gap-2" aria-busy="true" aria-label="Loading approvals"><Skeleton className="h-24" /><Skeleton className="h-24" /></div>}
        {!p.loading && p.failed.length === 0 && p.rows.length === 0 && <EmptyState title="Nothing waiting" description="Requests for you to decide show up here." />}
        {p.more.map((s) => (
          <p key={s.type} className="text-sm text-muted-foreground">
            {`Showing ${s.rows.length} of ${s.total} ${APPROVAL_TYPE_LABELS[s.type].toLowerCase()} requests. `}
            <SectionLink to={s.moreAt}>See all</SectionLink>
          </p>
        ))}
      </div>
      <ChoiceFoot entries={sheets.map((r) => ({ id: idOf(r), marks: marksOf(r) }))} selected={selected} busy={busy} onSelect={p.choice.select} onApprove={p.choice.approve} onReject={p.choice.reject} />
      <Decide row={p.rows.find((r) => r.key === open) ?? null} busy={busy} onClose={() => setOpen(null)} onEntry={p.choice.openEntry} />
    </div>
  );
}

function Waiting({ row, approve, onOpen, selected, busy, onToggle }: Readonly<{ row: ApprovalRow; approve?: () => void; onOpen: () => void; selected: ReadonlySet<string>; busy: boolean; onToggle: (id: string) => void }>) {
  const waited = waitingLabel(row.since, new Date());
  const pick = row.type === "timesheet" ? { label: `Select ${row.name}, ${row.subject}`, on: selected.has(idOf(row)), disabled: busy, toggle: () => onToggle(idOf(row)) } : undefined;
  return (
    <PickRow
      name={row.name}
      avatarUrl={row.avatarUrl}
      title={subjectOf(row)}
      lines={[row.name, row.details.filter((d) => d && !labelsOf(row).includes(d)).join(" · "), `Waiting since: ${waited.toLowerCase()}`]}
      end={labelsOf(row).map((f) => <Pill key={f} tone="warn">{f}</Pill>)}
      openLabel={`Open ${row.name}, ${subjectOf(row)}`}
      onOpen={onOpen}
      pick={pick}
      approve={approve}
      busy={busy}
    />
  );
}

/** Everything known about one request, and the two answers. A refusal asks for its reason in the page's own dialog. */
function Decide({ row, busy, onClose, onEntry }: Readonly<{ row: ApprovalRow | null; busy: boolean; onClose: () => void; onEntry: (id: string) => void }>) {
  const act = (decide: () => void) => () => {
    onClose();
    decide();
  };
  return (
    <Sheet open={Boolean(row)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="tm-sheet">
        {row && (
          <>
            <SheetHeader>
              <SheetTitle className="pr-10">{subjectOf(row)}</SheetTitle>
              <SheetDescription>{row.name}</SheetDescription>
            </SheetHeader>
            <ul className="tm-lines">
              {row.details.filter(Boolean).map((d, i) => <li key={i}>{d}</li>)}
              {labelsOf(row).filter((f) => !row.details.includes(f)).map((f) => <li key={f}>{f}</li>)}
              <li>{`Waiting since: ${waitingLabel(row.since, new Date()).toLowerCase()}`}</li>
            </ul>
            <div className="tm-acts">
              {row.type === "timesheet" && (
                <Button variant="outline" onClick={act(() => onEntry(idOf(row)))}>
                  <FileText aria-hidden="true" />
                  Full entry
                </Button>
              )}
              {row.open && row.type !== "timesheet" && (
                <Button asChild variant="outline">
                  <Link to={row.open} onClick={onClose}>
                    Open
                    <ArrowUpRight aria-hidden="true" />
                  </Link>
                </Button>
              )}
            </div>
            <div className="tm-acts">
              {row.reject && (
                <Button variant="outline" disabled={busy} onClick={act(row.reject)}>
                  <X aria-hidden="true" />
                  Reject
                </Button>
              )}
              {row.approve && (
                <Button disabled={busy} onClick={act(row.approve)}>
                  <Check aria-hidden="true" />
                  Approve
                </Button>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
