/**
 * "Earlier weeks" on a phone: the entries of pages/History.tsx grouped by week, with its status choice as chips and its other
 * filters in a sheet. Filtering, sums and deleting stay in the page; this only draws them.
 */
import { CircleAlert, Clock, FileText, ListFilter, Send, Trash2, Undo2, Check, Timer } from "lucide-react";
import { useState, type ReactNode } from "react";
import { TimesheetEntryDialog } from "../../TimesheetEntryDialog";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "../../ui/dialog";
import { Skeleton } from "../../ui/skeleton";
import { weekDays } from "../../../lib/attendance-calendar";
import { plainTextLength } from "../../../lib/safe-html";
import { Chips, Figures, Note, PhoneHead, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { STATUS } from "./status";
import { dayKeyOf, dayWords, hoursText, standingHours, weekWords } from "./week";
import { groupByWeek, searchRows } from "./history-rows";
import "./timesheet.css";

export interface PhoneHistoryProps {
  userId: string;
  rows: any[];
  filtered: any[];
  status: string;
  onStatus: (status: any) => void;
  query: string;
  onQuery: (query: string) => void;
  /** The page's own filter fields, and how many of them are set. */
  filterFields: ReactNode;
  filtersSet: number;
  filtersActive: boolean;
  onReset: () => void;
  summary: { count: number; hours: number; approved: number; pending: number; rejected: number };
  /** "This week against last week", per figure, in words. */
  trends: string[];
  capNotice: string | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  team: boolean;
  entryId: string | null;
  entrySeed: any;
  onOpen: (row: any) => void;
  onClose: () => void;
  canDelete: (row: any) => boolean;
  onDelete: (row: any) => void;
}

const ICON = { DRAFT: FileText, SUBMITTED: Send, APPROVED: Check, REJECTED: Undo2 } as const;
/** Only the person whose entry it is reads a bare "Edited" for their own change. */
function editedText({ lastEditedBy: by, userId, user }: any): string | null {
  if (!by) return null;
  return by.id === (userId ?? user?.id) ? "Edited" : `Edited by ${by.name}`;
}
const PAGE = 20;
const CHIPS = [
  { value: "ALL", label: "All" },
  { value: "REJECTED", label: "Returned" },
  { value: "SUBMITTED", label: "Waiting" },
  { value: "APPROVED", label: "Approved" },
  { value: "DRAFT", label: "Drafts" }
];

export default function PhoneHistory(p: Readonly<PhoneHistoryProps>) {
  const [limit, setLimit] = useState(PAGE);
  const found = searchRows(p.filtered, p.query);
  const weeks = groupByWeek(found.slice(0, limit), (row) => weekDays(dayKeyOf(row))[0]!);
  // Counts are only true while the server has not narrowed the list to one status.
  const counts = (status: string) => (p.status === "ALL" && status !== "ALL" ? p.rows.filter((r) => r.status === status).length : undefined);

  return (
    <div className="pt-page">
      <PhoneHead
        title="Earlier weeks"
        text={p.team ? "Entries of your team, by week" : "Entries by week"}
        end={
          <Dialog>
            <DialogTrigger asChild>
              <button type="button" className="pt-icon focus-ring" aria-label={p.filtersSet ? `Filters, ${p.filtersSet} set` : "Filters"}>
                <ListFilter aria-hidden="true" />
                {p.filtersSet > 0 && <span aria-hidden="true">{p.filtersSet}</span>}
              </button>
            </DialogTrigger>
            <DialogContent className="pt-sheet">
              <DialogHeader>
                <DialogTitle>Filters</DialogTitle>
                <DialogDescription>They narrow the list as you pick them.</DialogDescription>
              </DialogHeader>
              {p.filterFields}
              {p.trends.length > 0 && (
                <div className="text-sm">
                  <h3 className="font-semibold">This week against last week</h3>
                  <ul className="mt-1 text-muted-foreground">{p.trends.map((t) => <li key={t}>{t}</li>)}</ul>
                </div>
              )}
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={!p.filtersActive} onClick={p.onReset}>Reset all</Button>
                <DialogTrigger asChild>
                  <Button type="button">Show {found.length} {found.length === 1 ? "entry" : "entries"}</Button>
                </DialogTrigger>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        }
      />
      <Chips label="Status" value={p.status} onChange={(v) => { setLimit(PAGE); p.onStatus(v); }} options={CHIPS.map((c) => ({ ...c, count: counts(c.value) }))} />
      <input type="search" className="pt-search focus-ring" aria-label="Search task, activity, notes" placeholder="Search task, activity, notes" value={p.query} onChange={(e) => { setLimit(PAGE); p.onQuery(e.target.value); }} />

      <div className="pt-four mt-3">
        <Figures
          of={[
            { value: p.summary.count, label: "entries" },
            { value: hoursText(p.summary.hours), label: "logged" },
            { value: hoursText(p.summary.approved), label: "approved" },
            { value: hoursText(p.summary.pending), label: "waiting" }
          ]}
        />
      </div>
      {p.summary.rejected > 0 && <p className="mt-2 text-sm text-muted-foreground">Logged leaves out {hoursText(p.summary.rejected)} of returned work, which is logged again.</p>}
      {p.capNotice && (
        <div className="mt-3">
          <Note tone="info" icon={CircleAlert}><span data-testid="history-cap">{p.capNotice}</span></Note>
        </div>
      )}
      {p.failed && (
        <div className="mt-3">
          <Note tone="bad" icon={CircleAlert} action={<button type="button" onClick={p.onRetry}>Retry</button>}>Your history could not be loaded.</Note>
        </div>
      )}

      <p role="status" className="sr-only">{p.loading ? "" : `${found.length} entries shown`}</p>
      {p.loading && (
        <div className="pt-sk" aria-busy="true" aria-label="Loading your history">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}
      {!p.loading && !p.failed && found.length === 0 && (
        <div className="phone-card mt-4 grid justify-items-center gap-3 text-center text-sm">
          <Timer aria-hidden="true" className="size-6 text-muted-foreground" />
          <p>No entries match.</p>
          {(p.filtersActive || p.query) && <Button type="button" variant="outline" className="min-h-11" onClick={() => { p.onQuery(""); p.onReset(); }}>Show everything</Button>}
        </div>
      )}

      {weeks.map((w) => (
        <PhoneSection key={w.key} title={weekWords(w.key, weekDays(w.key)[6]!)} end={<span className="text-sm font-semibold tabular-nums">{hoursText(standingHours(w.rows))}</span>}>
          <PhoneList>
            {w.rows.map((row: any) => {
              const status = STATUS[row.status];
              const edited = editedText(row);
              const files = row.attachments?.length ?? 0;
              const fileWord = files === 1 ? "file" : "files";
              const fileText = files ? `${files} ${fileWord}` : null;
              return (
                <PhoneItem
                  key={row.id}
                  icon={ICON[row.status as keyof typeof ICON] ?? Clock}
                  tone={status?.tone}
                  title={`${dayWords(dayKeyOf(row), { weekday: "short", day: "numeric", month: "short" })}, ${row.project?.name ?? "Entry"}`}
                  text={
                    <>
                      {[p.team || row.userId !== p.userId ? row.user?.name : null, `${row.startTime} to ${row.endTime}`, row.ticket?.key, row.activityType, row.module?.name, edited, fileText, row.identityVerified ? "ID checked" : null]
                        .filter(Boolean)
                        .join(" · ")}
                      {row.status === "REJECTED" && plainTextLength(row.rejectionReason ?? "") > 0 && (
                        <span className="block text-destructive">{row.reviewedBy?.name ? `${row.reviewedBy.name}: ` : ""}“{row.rejectionReason}”</span>
                      )}
                    </>
                  }
                  end={
                    <span className="pt-end">
                      <span>{hoursText(Number(row.totalHours ?? 0))}</span>
                      <Pill tone={status?.tone}>{status?.label ?? row.status}</Pill>
                    </span>
                  }
                  onClick={() => p.onOpen(row)}
                />
              );
            })}
          </PhoneList>
        </PhoneSection>
      ))}
      {found.length > limit && (
        <Button type="button" variant="outline" className="mt-4 min-h-12 w-full" onClick={() => setLimit((n) => n + PAGE)}>
          Show {Math.min(PAGE, found.length - limit)} more
        </Button>
      )}

      <TimesheetEntryDialog
        entryId={p.entryId}
        initialEntry={p.entrySeed}
        onClose={p.onClose}
        footerExtras={(entry) =>
          p.canDelete(entry) ? (
            <Button type="button" variant="outline" className="text-destructive" onClick={() => p.onDelete(entry)}>
              <Trash2 className="h-4 w-4" />Delete
            </Button>
          ) : null
        }
      />
    </div>
  );
}
