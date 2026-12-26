/**
 * Calibration as the mockup shows it: ratings by manager, the share of people beside the guide, points to discuss and
 * the people to discuss. A rating changes only when one is chosen from the menu and a reason is given; nothing is
 * dragged, and no rating is ever proposed.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Download } from "lucide-react";
import { useState } from "react";
import { HR_PERF_DISCUSS_LABELS, hrPerfDiscussFlags, type HrPerfCalibrationRow, type HrPerfCalibrationView, type HrPerfCycleView } from "@timesheet/shared";
import { levelName, score2 } from "../../lib/hr-perf";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_PERF_KEY, hrPerfApi, refreshPerf } from "../../services/hr-perf-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Progress } from "../ui/progress";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrLoadError } from "../people/hr-org-ui";
import { PerfCard, PerfLink, PerfProblem, useAction } from "./HrPerfParts";
import { PerfTextDialog } from "./PerfDialogs";
import { downloadExport } from "./export";

interface Picked {
  reviewerId: string | null;
  rating: number;
}

export function HrCalibration({ cycle }: Readonly<{ cycle: HrPerfCycleView }>) {
  const qc = useQueryClient();
  const key = [...HR_PERF_KEY, "calibration", cycle.id];
  const view = useQuery({ queryKey: key, queryFn: () => hrPerfApi.calibration(cycle.id), retry: false });
  const [filter, setFilter] = useState<Picked | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [change, setChange] = useState<{ row: HrPerfCalibrationRow; to: number } | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const action = useAction();
  const v = view.data;
  if (view.isLoading) return <Skeleton className="h-96 w-full" />;
  if (!v) return <HrLoadError error={view.error} fallback="Calibration could not be loaded." onRetry={() => view.refetch()} />;

  const done = (next: HrPerfCalibrationView, message: string) => {
    toast.success(message);
    setChange(null);
    setReopening(false);
    qc.setQueryData(key, next);
    refreshPerf(qc);
  };
  const reload = () => view.refetch();
  const ready = v.rows.filter((r) => !r.locked).length;
  let shown = v.rows.filter((r) => everyone || r.flags.length > 0);
  if (filter) shown = v.rows.filter((r) => r.finalRating === filter.rating && (r.reviewer?.id ?? null) === filter.reviewerId);

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{`${v.rows.length} of ${v.rows.length + v.waiting} reviews submitted`}</p>
        <div className="flex flex-wrap items-center gap-2">
          {cycle.can.exportRatings && (
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => action.run(() => downloadExport(cycle, "ratings"))}>
              <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Export
            </Button>
          )}
          {v.can.reopen && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { action.clear(); setReopening(true); }}>Reopen calibration</Button>}
          {v.can.finish && (
            <Button type="button" className="min-h-[44px]" disabled={action.busy} onClick={() => setFinishing(true)}>
              <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Finish calibration
            </Button>
          )}
        </div>
      </div>
      {v.can.finish && <p className="text-xs text-muted-foreground">{`Finishing locks ratings. HR publishes them on ${longDay(cycle.cycle.publishOn)}.`}</p>}
      {v.callerIsIn && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">You are in this cycle, so your own review is not listed. Somebody else has to calibrate you.</p>}
      {!change && !reopening && <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />}

      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Grid view={v} onPick={setFilter} />
        <Share view={v} />
      </div>
      <Points rows={v.rows} />

      <PerfCard title="People to discuss" index={3}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {filter ? (
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setFilter(null)}>{`Showing rating ${filter.rating} only. Show all to discuss`}</Button>
          ) : (
            <Button type="button" variant="outline" className="min-h-[44px]" aria-pressed={everyone} onClick={() => setEveryone(!everyone)}>{everyone ? "Show only people to discuss" : "Show everyone"}</Button>
          )}
        </div>
        {shown.length === 0 && <p className="text-sm text-muted-foreground">Nobody to discuss.</p>}
        {/* The column names, on wide screens only: on narrow ones each value carries its own. */}
        {shown.length > 0 && (
          <div aria-hidden="true" data-testid="perf-discuss-head" className={`hidden gap-2 border-b border-border pb-1 text-xs font-semibold text-muted-foreground lg:grid ${DISCUSS_COLUMNS}`}>
            {["Person", "Manager", "Self", "Manager rating", "Why", "Final rating"].map((h) => <span key={h}>{h}</span>)}
          </div>
        )}
        <ul className="grid min-w-0 divide-y divide-border">
          {shown.map((row) => (
            <li key={row.entryId} className={`grid min-w-0 grid-cols-2 items-center gap-2 py-3 first:pt-0 ${DISCUSS_COLUMNS}`}>
              <div className="col-span-2 min-w-0 lg:col-span-1">
                <PerfLink to={`/app/reviews/${encodeURIComponent(row.entryId)}`}>{row.person.name}</PerfLink>
                {row.designation && <p className="break-words text-xs text-muted-foreground">{row.designation}</p>}
              </div>
              <Cell label="Manager" value={row.reviewer?.name ?? "Nobody"} />
              <Cell label="Self" value={score2(row.selfScore)} />
              <Cell label="Manager rating" value={`${row.managerRating} (${score2(row.score)})`} />
              <div className="col-span-2 flex min-w-0 flex-wrap gap-1 lg:col-span-1">
                {row.flags.map((f) => <Badge key={f} variant="warning">{HR_PERF_DISCUSS_LABELS[f]}</Badge>)}
              </div>
              <div className="col-span-2 flex flex-wrap items-center gap-2 lg:col-span-1 lg:justify-end">
                <span className="text-xs text-muted-foreground lg:hidden">Final rating</span>
                {v.can.change && !row.locked ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Final rating for ${row.person.name}: ${row.finalRating}. Change`}>
                        {row.finalRating}
                        <ChevronDown className="ml-1 h-4 w-4" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {v.scale.levels.map((level, i) => (
                        <DropdownMenuItem key={level.label} className="min-h-[44px]" disabled={i + 1 === row.finalRating} onSelect={() => { action.clear(); setChange({ row, to: i + 1 }); }}>{`${i + 1} · ${level.label}`}</DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Badge variant="secondary">{row.locked ? `${row.finalRating}, locked` : String(row.finalRating)}</Badge>
                )}
              </div>
            </li>
          ))}
        </ul>
      </PerfCard>

      {change && (
        <PerfTextDialog
          title={`Change ${change.row.person.name} from ${change.row.finalRating} to ${change.to}`}
          description={`${levelName(v.scale, change.row.finalRating)} to ${levelName(v.scale, change.to)}. The change and your reason are logged.`}
          label="Why the rating changes"
          action="Change rating"
          busy={action.busy}
          problem={action.problem}
          onClose={() => setChange(null)}
          onSubmit={(reason) => action.run(() => hrPerfApi.finalRating(change.row.entryId, { from: change.row.finalRating, to: change.to, reason }), (next) => done(next, "Rating changed"))}
        >
          {action.stale && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { setChange(null); action.clear(); runInBackground(reload()); }}>Load the latest</Button>}
        </PerfTextDialog>
      )}
      {reopening && (
        <PerfTextDialog title="Reopen calibration" description="Ratings that are not published can change again." label="Reason" action="Reopen" busy={action.busy} problem={action.problem} onClose={() => setReopening(false)} onSubmit={(reason) => action.run(() => hrPerfApi.reopenCalibration(cycle.id, reason), (next) => done(next, "Calibration reopened"))} />
      )}
      <HrConfirmDialog
        open={finishing}
        title="Finish calibration?"
        body={`${ready} submitted ${ready === 1 ? "review is" : "reviews are"} locked. ${v.waiting} not submitted yet can be calibrated later.`}
        action="Finish calibration"
        onClose={() => setFinishing(false)}
        onConfirm={() => {
          setFinishing(false);
          action.run(() => hrPerfApi.finishCalibration(cycle.id, ready, v.waiting), (next) => done(next, "Calibration finished"));
        }}
      />
    </div>
  );
}

/** One set of widths for the heading and every row, so the values stand under their names. */
const DISCUSS_COLUMNS = "lg:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_4rem_6rem_minmax(0,2fr)_6.5rem]";

function Cell({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <p className="min-w-0 break-words text-sm">
      <span className="block text-xs text-muted-foreground lg:sr-only">{label}</span>
      {value}
    </p>
  );
}

function Grid({ view, onPick }: Readonly<{ view: HrPerfCalibrationView; onPick: (p: Picked) => void }>) {
  const levels = view.scale.levels;
  const head = (i: number) => (i === 0 || i === levels.length - 1 || i === Math.floor(levels.length / 2) ? `${i + 1} ${levels[i]!.label}` : String(i + 1));
  const total = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
  return (
    <PerfCard title="Ratings by manager">
      <div className="relative min-w-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th scope="col" className="p-2 text-left">Manager</th>
              {levels.map((level, i) => <th key={level.label} scope="col" className="p-2 text-center">{head(i)}</th>)}
              <th scope="col" className="p-2 text-center">People</th>
            </tr>
          </thead>
          <tbody>
            {view.grid.map((line) => {
              const name = line.reviewer?.name ?? "No manager";
              return (
                <tr key={line.reviewer?.id ?? ""} className="border-b border-border">
                  <th scope="row" className="p-2 text-left font-semibold">{name}</th>
                  {line.counts.map((n, i) => (
                    <td key={levels[i]?.label ?? i} className="p-1 text-center">
                      {n > 0 ? (
                        <button type="button" aria-label={`${name}: show the ${n} rated ${i + 1}`} onClick={() => onPick({ reviewerId: line.reviewer?.id ?? null, rating: i + 1 })} className="focus-ring h-11 min-w-[44px] rounded-lg bg-primary/10 px-2 font-semibold text-primary dark:text-foreground">{n}</button>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </td>
                  ))}
                  <td className="p-2 text-center tabular-nums">{total(line.counts)}</td>
                </tr>
              );
            })}
            <tr>
              <th scope="row" className="p-2 text-left font-semibold">Total</th>
              {view.total.map((n, i) => <td key={levels[i]?.label ?? i} className="p-2 text-center font-semibold tabular-nums">{n}</td>)}
              <td className="p-2 text-center font-semibold tabular-nums">{total(view.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </PerfCard>
  );
}

function Share({ view }: Readonly<{ view: HrPerfCalibrationView }>) {
  const all = view.total.reduce((a, b) => a + b, 0);
  return (
    <PerfCard title="Share of people" index={1}>
      <ul className="grid min-w-0 gap-2">
        {view.total.map((n, i) => {
          const share = all === 0 ? 0 : Math.round((n / all) * 100);
          const guide = view.scale.guide?.[i];
          return (
            <li key={view.scale.levels[i]?.label ?? i} className="grid min-w-0 grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3 text-sm">
              <span>{`Rating ${i + 1}`}</span>
              <Progress value={share} className="h-3" aria-label={`Rating ${i + 1}: ${share}%`} />
              <span className="font-semibold tabular-nums">
                {`${share}%`}
                {guide !== undefined && <span className="font-normal text-muted-foreground">{` guide ${guide}%`}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </PerfCard>
  );
}

function Points({ rows }: Readonly<{ rows: HrPerfCalibrationRow[] }>) {
  const points = hrPerfDiscussFlags.flatMap((flag) => {
    const n = rows.filter((r) => r.flags.includes(flag)).length;
    return n === 0 ? [] : [`${n} ${n === 1 ? "person" : "people"}: ${HR_PERF_DISCUSS_LABELS[flag].toLowerCase()}.`];
  });
  return (
    <PerfCard title="Points to discuss" index={2}>
      {points.length === 0 && <p className="text-sm text-muted-foreground">Nothing stands out.</p>}
      <ul className="grid list-disc gap-1.5 pl-4 text-sm">{points.map((p) => <li key={p}>{p}</li>)}</ul>
      <p className="text-xs text-muted-foreground">From fixed rules on the reviews, not from AI. The guide is a reference only.</p>
    </PerfCard>
  );
}
