/** Timesheet approvals on a phone. The page keeps the filters, the choice and the decisions; this draws them. */
import { Search, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { markLabels, reviewMarks } from "../../../lib/review-marks";
import { useFaceStatus } from "../../../lib/use-face-status";
import type { ApprovalQueueParams } from "../../../services/api";
import { Button } from "../../ui/button";
import type { CalendarDayAnnotations } from "../../ui/calendar-primitives";
import { DateRangePicker, type DateRangeValue } from "../../ui/date-range-picker";
import { EmptyState } from "../../ui/empty-state";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { TablePager } from "../../UserBulkToolbar";
import { useTimesheetDecision } from "../../useTimesheetDecision";
import { Chips, Pill, type Tone } from "../kit";
import { ChoiceFoot } from "./ChoiceFoot";
import { PickRow } from "./PickRow";

type Status = NonNullable<ApprovalQueueParams["status"]>;

const STATUS_PILL: Record<string, { tone: Tone; label: string }> = {
  SUBMITTED: { tone: "info", label: "Waiting" },
  APPROVED: { tone: "good", label: "Approved" },
  REJECTED: { tone: "bad", label: "Rejected" },
  DRAFT: { tone: "plain", label: "Draft" }
};

const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const plain = (html: string | null | undefined) => new DOMParser().parseFromString(html ?? "", "text/html").body.textContent?.trim() ?? "";

interface Props {
  search: string;
  onSearch: (v: string) => void;
  status: Status;
  onStatus: (v: Status) => void;
  awaiting: number | undefined;
  project: string;
  onProject: (v: string) => void;
  projects: { id: string; name: string }[];
  activity: string;
  onActivity: (v: string) => void;
  activities: string[];
  range: DateRangeValue;
  onRange: (v: DateRangeValue) => void;
  /** Entries per day, for the calendar. */
  days: CalendarDayAnnotations;
  filtersActive: boolean;
  onReset: () => void;
  rows: any[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelect: (ids: string[]) => void;
  onOpen: (row: any) => void;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}

export function PhoneTimesheetApprovals(p: Readonly<Props>) {
  return (
    <div className="tm-page">
      <Filters {...p} />
      <Rows {...p} />
      {p.total > 0 && <TablePager page={p.page} pageSize={p.pageSize} total={p.total} sizes={[25, 50, 100]} onPage={p.onPage} onPageSize={p.onPageSize} />}
      <ChoiceFoot entries={p.rows.filter((r) => r.status === "SUBMITTED").map((r) => ({ id: r.id, marks: reviewMarks(r) }))} selected={p.selected} busy={p.busy} onSelect={p.onSelect} onApprove={p.onApprove} onReject={p.onReject} />
    </div>
  );
}

function Filters(p: Readonly<Props>) {
  const [open, setOpen] = useState(false);
  const extra = [p.project !== "all", p.activity !== "all", Boolean(p.range.from || p.range.to)].filter(Boolean).length;
  return (
    <>
      <Chips
        label="Status"
        value={p.status}
        onChange={p.onStatus}
        options={[
          { value: "SUBMITTED", label: "Waiting", count: p.awaiting },
          { value: "APPROVED", label: "Approved" },
          { value: "REJECTED", label: "Rejected" },
          { value: "DRAFT", label: "Draft" },
          { value: "ALL", label: "All" }
        ]}
      />
      <div className="flex min-w-0 flex-wrap gap-2">
        <div className="tm-search min-w-[10rem] flex-1">
          <Search aria-hidden="true" />
          <Input value={p.search} onChange={(e) => p.onSearch(e.target.value)} placeholder="Name, email or task" aria-label="Search" />
        </div>
        <Button variant="outline" className="min-h-[44px]" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <SlidersHorizontal aria-hidden="true" />
          {extra > 0 ? `Filters (${extra})` : "Filters"}
        </Button>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="tm-sheet" aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Filters</SheetTitle>
          </SheetHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="tm-project">Project</Label>
              <Select value={p.project} onValueChange={p.onProject}>
                <SelectTrigger id="tm-project" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All projects</SelectItem>
                  {p.projects.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tm-activity">Activity</Label>
              <Select value={p.activity} onValueChange={p.onActivity}>
                <SelectTrigger id="tm-activity" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All activities</SelectItem>
                  {p.activities.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tm-range">Work date</Label>
              <DateRangePicker id="tm-range" value={p.range} onChange={p.onRange} placeholder="All time" className="w-full" dayAnnotations={p.days} />
            </div>
            <div className="tm-acts">
              <Button variant="outline" disabled={!p.filtersActive} onClick={p.onReset}>Reset</Button>
              <Button onClick={() => setOpen(false)}>Show entries</Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

function Rows(p: Readonly<Props>) {
  // Swiping is the entry's own Approve, so not while approving asks for an identity check, and not beside a choice of several.
  const decision = useTimesheetDecision();
  const face = useFaceStatus().data;
  const swipable = face?.requiredForApproval === false && p.selected.size === 0;
  if (p.loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading entries"><Skeleton className="h-24" /><Skeleton className="h-24" /></div>;
  if (p.failed) return <EmptyState title="The entries could not be loaded" action={<Button variant="outline" onClick={p.onRetry}>Retry</Button>} />;
  if (p.rows.length === 0) return <EmptyState title={p.filtersActive ? "No entries match the filters" : "Nothing pending"} description={p.filtersActive ? "Change or reset the filters." : "You're all caught up."} />;
  return (
    <ul className="tm-rows" aria-label="Timesheet entries">
      {p.rows.map((row) => {
        const approve = swipable && row.status === "SUBMITTED" && decision.canDecide(row) ? () => decision.requestApprove(row) : undefined;
        return <Entry key={row.id} row={row} {...p} busy={p.busy || decision.isDeciding} approve={approve} />;
      })}
    </ul>
  );
}

function Entry({ row, selected, busy, onToggle, onOpen, approve }: Readonly<Props & { row: any; approve?: () => void }>) {
  const name = row.user?.name ?? "Someone";
  const when = dayLabel(String(row.workDate).slice(0, 10));
  const hours = `${Number(row.totalHours).toFixed(2)}h`;
  const pill = STATUS_PILL[row.status as string];
  const flags = markLabels(reviewMarks(row));
  const waiting = row.status === "SUBMITTED";
  return (
    <PickRow
      name={name}
      avatarUrl={row.user?.avatarUrl}
      title={`${hours}, ${when}`}
      lines={[name, [row.project?.name, row.activityType].filter(Boolean).join(" · "), plain(row.taskDescription).slice(0, 90), row.attachments?.length ? `${row.attachments.length} attached` : ""]}
      end={
        <>
          {!waiting && pill && <Pill tone={pill.tone}>{pill.label}</Pill>}
          {flags.map((f) => <Pill key={f} tone="warn">{f}</Pill>)}
        </>
      }
      openLabel={`Open ${name}, ${when}, ${hours}`}
      onOpen={() => onOpen(row)}
      pick={waiting ? { label: `Select ${name}, ${when}`, on: selected.has(row.id), disabled: busy, toggle: () => onToggle(row.id) } : undefined}
      approve={approve}
      busy={busy}
    />
  );
}
