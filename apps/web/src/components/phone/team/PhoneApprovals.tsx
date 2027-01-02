/**
 * Waiting for me on a phone: to decide and to do, chips by kind. A row to decide opens what is needed to decide; a row to do
 * opens its page. Timesheets are chosen several at once through the same bulk route and limit as Timesheet approvals; plain
 * time-off and attendance requests are approved one after another.
 */
import { ArrowUpRight, Check, FileText, ListChecks, X } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { BatchApproval } from "../../useBatchApproval";
import { APPROVAL_TYPE_LABELS, waitingLabel, type ApprovalRow, type ApprovalSource, type ApprovalTab } from "../../../lib/my-approvals";
import { serverMessage } from "../../../lib/payroll";
import { markLabels, type ReviewMarks } from "../../../lib/review-marks";
import { useFaceStatus } from "../../../lib/use-face-status";
import { LeaversLine } from "../../exit-work/LeaversLine";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Chips, Note, PhoneFoot, PhoneHead, Pill, SectionLink } from "../kit";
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
  batch: BatchApproval;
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
  const navigate = useNavigate();
  const toDecide = p.rows.filter((r) => !r.todo);
  const toDo = p.rows.filter((r) => r.todo);
  const sheets = p.rows.filter((r) => r.type === "timesheet");
  const picking = p.batch.selected.size;
  const { selected, toggle } = p.choice;
  // One kind at a time: while one is ticked, the other's boxes are off, and this says why.
  const whyId = useId();
  const why = oneKind(selected.size, picking, sheets.length, p.batch.open.size);
  const busy = p.busy || p.choice.pending;
  const waiting = p.tabs[0]?.count ?? 0;
  const count = p.loading ? undefined : `${waiting} waiting`;

  return (
    <div className="tm-page">
      <PhoneHead title="Waiting for me" text={count} end={p.delegateTo && <SectionLink to={p.delegateTo}>Delegate</SectionLink>} />
      <LeaversLine />
      <Chips label="Kind" value={p.filter} onChange={p.onFilter} options={p.tabs.map((t) => ({ value: t.value, label: t.label, count: t.count }))} />
      <div aria-live="polite" className="tm-page">
        {p.failed.map((s) => (
          <Note key={s.type} tone="bad" action={<button type="button" className="focus-ring" aria-label={`Try again: ${APPROVAL_TYPE_LABELS[s.type]}`} onClick={s.retry}>Retry</button>}>
            {`${APPROVAL_TYPE_LABELS[s.type]}${s.todo ? "" : " requests"} could not be loaded. ${serverMessage(s.error, "")}`.trim()}
          </Note>
        ))}
        {toDecide.length > 0 && (
          <>
            <h2 className="px-1 text-sm font-semibold">To decide</h2>
            <p id={whyId} role="status" className={why ? "px-1 text-sm text-muted-foreground" : "sr-only"}>{why}</p>
            <ul className="tm-rows" aria-label="Waiting for your decision">
              {toDecide.map((r) => (
                <Waiting key={r.key} row={r} approve={selected.size === 0 && picking === 0 && maySwipe(r, face) ? r.approve : undefined} onOpen={() => setOpen(r.key)} selected={selected} busy={busy} onToggle={toggle} batch={p.batch} whyId={why ? whyId : undefined} />
              ))}
            </ul>
          </>
        )}
        {toDo.length > 0 && (
          <>
            <h2 className="px-1 text-sm font-semibold">To do</h2>
            <ul className="tm-rows" aria-label="Waiting for you to do">
              {toDo.map((r) => (
                <PickRow key={r.key} name={r.name} avatarUrl={r.avatarUrl} title={subjectOf(r)} lines={[r.name, r.details.filter(Boolean).join(" · ")]} openLabel={`Open ${r.name}, ${subjectOf(r)}`} onOpen={() => r.open && navigate(r.open)} />
              ))}
            </ul>
          </>
        )}
        {p.loading && <div className="grid gap-2" aria-busy="true" aria-label="Loading what waits for you"><Skeleton className="h-24" /><Skeleton className="h-24" /></div>}
        {!p.loading && p.failed.length === 0 && p.rows.length === 0 && <EmptyState title="Nothing waiting" description="Requests to decide and things to do show up here." />}
        {p.more.map((s) => (
          <p key={s.type} className="text-sm text-muted-foreground">
            {s.moreNote ?? `Showing ${s.rows.length} of ${s.total} ${APPROVAL_TYPE_LABELS[s.type].toLowerCase()}${s.todo ? "" : " requests"}. `}
            {!s.moreNote && <SectionLink to={s.moreAt}>See all</SectionLink>}
          </p>
        ))}
      </div>
      {/* One bar at a time: what is ticked decides which one. */}
      {picking === 0 && (selected.size > 0 || sheets.length > 1) && (
        <ChoiceFoot entries={sheets.map((r) => ({ id: idOf(r), marks: marksOf(r) }))} selected={selected} busy={busy} onSelect={p.choice.select} onApprove={p.choice.approve} onReject={p.choice.reject} />
      )}
      {(picking > 0 || (selected.size === 0 && sheets.length < 2 && p.batch.open.size > 1)) && <RequestFoot batch={p.batch} busy={busy} />}
      <Decide row={p.rows.find((r) => r.key === open) ?? null} busy={busy} onClose={() => setOpen(null)} onEntry={p.choice.openEntry} />
    </div>
  );
}

/** What is said while boxes of the other kind are off. Empty when there are none. */
function oneKind(sheetsTicked: number, requestsTicked: number, sheets: number, requests: number): string {
  if (requestsTicked > 0 && sheets > 0) return "Timesheets and requests are approved separately. Clear the ticked requests to choose timesheets.";
  if (sheetsTicked > 0 && requests > 0) return "Timesheets and requests are approved separately. Clear the ticked timesheets to choose requests.";
  return "";
}

/** The box of a row, if it can be approved with others. A box already ticked can always be unticked. */
function pickOf(row: ApprovalRow, { selected, busy, onToggle, batch, whyId }: { selected: ReadonlySet<string>; busy: boolean; onToggle: (id: string) => void; batch: BatchApproval; whyId?: string }) {
  const sheet = row.type === "timesheet";
  if (!sheet && !batch.open.has(row.key)) return undefined;
  const on = sheet ? selected.has(idOf(row)) : batch.selected.has(row.key);
  const off = !on && (sheet ? batch.selected.size : selected.size) > 0;
  return { label: `Select ${row.name}, ${row.subject}`, on, disabled: busy || off, describedBy: off ? whyId : undefined, toggle: () => (sheet ? onToggle(idOf(row)) : batch.toggle(row.key)) };
}

function Waiting({ row, approve, onOpen, selected, busy, onToggle, batch, whyId }: Readonly<{ row: ApprovalRow; approve?: () => void; onOpen: () => void; selected: ReadonlySet<string>; busy: boolean; onToggle: (id: string) => void; batch: BatchApproval; whyId?: string }>) {
  const waited = waitingLabel(row.since, new Date());
  const pick = pickOf(row, { selected, busy, onToggle, batch, whyId });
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

function RequestFoot({ batch, busy }: Readonly<{ batch: BatchApproval; busy: boolean }>) {
  const chosen = batch.selected.size;
  return (
    <PhoneFoot>
      <div className="tm-foot">
        {chosen === 0 ? (
          <div className="tm-acts">
            <Button variant="outline" disabled={busy} onClick={batch.selectAll}>
              <ListChecks aria-hidden="true" />
              Select {batch.open.size} requests with nothing flagged
            </Button>
          </div>
        ) : (
          <>
            <div className="tm-foot-say">
              <p role="status">{`${chosen} of ${batch.open.size} selected`}</p>
              <button type="button" className="focus-ring" disabled={busy} onClick={batch.clear}>Clear</button>
            </div>
            <div className="tm-acts">
              <Button disabled={busy} onClick={batch.approve}>
                <Check aria-hidden="true" />
                Approve {chosen}
              </Button>
            </div>
          </>
        )}
      </div>
    </PhoneFoot>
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
