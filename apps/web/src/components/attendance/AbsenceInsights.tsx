/**
 * 7.x absence insights on screen: the absence score (Bradford factor) and pattern in the person
 * dialog, the person's own card on My attendance (only when the workspace shows it), the sortable
 * table on Team, Insights, and the advisory coverage note on leave requests.
 *
 * Every piece renders NOTHING while its feature is off or the API refuses (403): the server decides
 * who may see a score (api absence-score.service.ts), and a hidden section is not a gate. The caveat
 * that the score is a prompt for a conversation, not a decision, sits beside every score shown.
 */
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, CalendarRange, Info, Users2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  bandBadgeText,
  bandVariant,
  coverageLines,
  daysWord,
  patternDateLines,
  patternSummary,
  scoreExplanation,
  sortAbsenceRows,
  spellRangeText,
  spellSourceText,
  thresholdText,
  type AbsenceSortKey
} from "../../lib/absence-insights";
import { cn } from "../../lib/utils";
import { absenceApi, type AbsenceBand, type AbsenceConfigView, type PersonAbsence, type TeamAbsenceResponse } from "../../services/absence-api";
import type { CoverageResult } from "../../services/leave-api";
import { Badge } from "../ui/badge";
import { Skeleton } from "../ui/skeleton";
import { SectionCard } from "./attendance-ui";

export function AbsenceCaveat({ text, className }: Readonly<{ text: string; className?: string }>) {
  return (
    <p className={cn("flex items-start gap-1.5 rounded-md border border-dashed border-border p-2 text-xs text-muted-foreground", className)} data-testid="absence-caveat">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

function BandBadge({ band, score }: Readonly<{ band: AbsenceBand; score: number }>) {
  const text = bandBadgeText(band, score);
  if (!text) return null;
  return <Badge variant={bandVariant(band.level)} className="tabular-nums">{text}</Badge>;
}

/** The score, its band and the spells behind it, and the pattern with its dates. */
function AbsenceBody({ config, person, own }: Readonly<{ config: AbsenceConfigView; person: PersonAbsence; own: boolean }>) {
  const b = person.bradford;
  const p = person.pattern;
  return (
    <div className="grid gap-3 text-sm">
      {b && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-black tabular-nums">{b.score}</span>
            <span className="text-xs text-muted-foreground">absence score (Bradford factor), last 52 weeks</span>
            <BandBadge band={b.band} score={b.score} />
          </div>
          <p className="text-xs text-muted-foreground">{scoreExplanation(b.spells, b.days, b.score)}</p>
          {config.bands && (
            <p className="text-xs text-muted-foreground">
              Bands: {config.bands.labels.map((l, i) => `${l} from ${config.bands!.thresholds[i]}`).join(", ")}.
            </p>
          )}
          {b.spellList.length > 0 && (
            <ul className="grid gap-1" aria-label={own ? "Your counted absences" : "Counted absences"} data-testid="absence-spells">
              {b.spellList.map((s) => (
                <li key={s.start} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-md border border-border px-2 py-1.5 text-xs">
                  <span className="font-medium tabular-nums">{spellRangeText(s)}</span>
                  <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
                    {daysWord(s.days)} · {spellSourceText(s)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {p && (
        <div className="grid gap-1.5" data-testid="absence-pattern">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pattern, last {p.windowDays} days</span>
            {p.flagged ? (
              <Badge variant="warning" className="gap-1">
                <CalendarRange className="h-3 w-3" aria-hidden="true" />
                Pattern: around weekends/holidays
              </Badge>
            ) : (
              <span className="text-xs text-muted-foreground">No pattern</span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {patternLine(p.matching, p.total, config.patternSharePercent, config.patternMinDays)}
          </p>
          {p.flagged && p.dates.length > 0 && (
            <ul className="flex flex-wrap gap-1">
              {patternDateLines(p.dates).map((line) => (
                <li key={line}>
                  <Badge variant="muted">{line}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <AbsenceCaveat text={config.caveat} />
    </div>
  );
}

/** Person dialog: one request on demand; nothing at all while off or outside the viewer's scope. */
export function AbsenceScoreSection({ userId }: Readonly<{ userId: string }>) {
  const q = useQuery({ queryKey: ["attendance", "absence", "person", userId], queryFn: () => absenceApi.person(userId), retry: false, staleTime: 60_000 });
  if (q.isLoading) return <Skeleton className="h-24 w-full" />;
  if (!q.data?.enabled) return null;
  return (
    <section aria-labelledby="person-absence" className="grid gap-2" data-testid="person-absence">
      <h3 id="person-absence" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Absence insights</h3>
      <AbsenceBody config={q.data} person={q.data.person} own={false} />
    </section>
  );
}

/** My attendance: the person's own score, only while the workspace shows people their own. */
export function MyAbsenceCard() {
  const q = useQuery({ queryKey: ["attendance", "absence", "me"], queryFn: absenceApi.me, retry: false, staleTime: 60_000 });
  // An error renders nothing, like "off": a card about a feature someone may not have is worse than none.
  if (!q.data?.enabled) return null;
  return (
    <SectionCard title="Your absence score" description="What your manager sees about your absence over the last year, and why." headingId="att-absence">
      <AbsenceBody config={q.data} person={q.data.person} own />
    </SectionCard>
  );
}

type Sort = { key: AbsenceSortKey; dir: "asc" | "desc" };

/** "3 of 4 counted days fall around weekends or holidays (flagged at 60% and at least 3 days)." */
function patternLine(matching: number, total: number, share: number | null, minDays: number | null): string {
  if (total === 0) return "No counted absence in this window.";
  const rule = share == null ? "" : ` (flagged at ${share}% and at least ${minDays} days)`;
  return `${patternSummary(matching, total)}${rule}.`;
}

function ariaSortOf(active: boolean, dir: "asc" | "desc"): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

function SortHeader({ label, k, sort, onSort, className }: Readonly<{ label: string; k: AbsenceSortKey; sort: Sort; onSort: (s: Sort) => void; className?: string }>) {
  const active = sort.key === k;
  const next: Sort = { key: k, dir: active && sort.dir === "desc" ? "asc" : "desc" };
  const Icon = sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" aria-sort={ariaSortOf(active, sort.dir)} className={cn("px-2 py-1.5 font-medium", className)}>
      <button type="button" className="focus-ring inline-flex items-center gap-1 rounded hover:text-foreground" onClick={() => onSort(k === "name" && !active ? { key: k, dir: "asc" } : next)}>
        {label}
        {active && <Icon className="h-3 w-3" aria-hidden="true" />}
      </button>
    </th>
  );
}

/** Team, Insights: one sortable row per person in the filtered scope. Pooled counts only above the minimum group size. */
export function AbsenceScoresTable({ data, onOpenPerson }: Readonly<{ data: Extract<TeamAbsenceResponse, { enabled: true }>; onOpenPerson?: (id: string, name: string) => void }>) {
  const [sort, setSort] = useState<Sort>({ key: data.bradford ? "score" : "pattern", dir: "desc" });
  const rows = useMemo(() => sortAbsenceRows(data.people, sort.key, sort.dir), [data.people, sort]);
  if (data.people.length === 0) return <p className="text-xs text-muted-foreground">No one matches these filters.</p>;
  return (
    <div className="grid min-w-0 gap-2">
      {data.summary && data.bands && (
        <p className="text-xs text-muted-foreground" data-testid="absence-summary">
          {data.bands.labels.map((l, i) => `${data.summary!.byBand[i]} at ${l}`).join(" · ")}
          {data.pattern ? ` · ${data.summary.patternFlagged} with a pattern` : ""}
        </p>
      )}
      {!data.summary && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Users2 className="h-3.5 w-3.5" aria-hidden="true" />
          Group counts are hidden: fewer than {data.minGroupSize} people match.
        </p>
      )}
      <div className="min-w-0 overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[30rem] text-left text-xs" data-testid="absence-table">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <SortHeader label="Person" k="name" sort={sort} onSort={setSort} />
              {data.bradford && <SortHeader label="Score" k="score" sort={sort} onSort={setSort} className="text-right" />}
              {data.bradford && <SortHeader label="Spells" k="spells" sort={sort} onSort={setSort} className="text-right" />}
              {data.bradford && <SortHeader label="Days" k="days" sort={sort} onSort={setSort} className="text-right" />}
              {data.pattern && <SortHeader label="Pattern" k="pattern" sort={sort} onSort={setSort} />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} className="border-t border-border">
                <td className="max-w-[14rem] px-2 py-1.5">
                  {onOpenPerson ? (
                    <button type="button" className="focus-ring truncate rounded text-left font-medium hover:underline" onClick={() => onOpenPerson(r.userId, r.name)}>
                      {r.name}
                    </button>
                  ) : (
                    <span className="truncate font-medium">{r.name}</span>
                  )}
                  {r.department && <span className="block truncate text-muted-foreground">{r.department}</span>}
                </td>
                {data.bradford && (
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    <span className="inline-flex items-center justify-end gap-1.5">
                      {r.score ?? "—"}
                      {r.band && r.band.level > 0 && <Badge variant={bandVariant(r.band.level)}>{r.band.label}</Badge>}
                    </span>
                  </td>
                )}
                {data.bradford && <td className="px-2 py-1.5 text-right tabular-nums">{r.spells ?? "—"}</td>}
                {data.bradford && <td className="px-2 py-1.5 text-right tabular-nums">{r.days ?? "—"}</td>}
                {data.pattern && (
                  <td className="px-2 py-1.5">
                    {r.pattern?.flagged ? (
                      <Badge variant="warning" title={patternSummary(r.pattern.matching, r.pattern.total)}>
                        Around weekends/holidays
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">{r.pattern ? `${r.pattern.matching} of ${r.pattern.total}` : "—"}</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <AbsenceCaveat text={data.caveat} />
    </div>
  );
}

/**
 * Advisory coverage note (leave apply form and the approval card). Never blocks: it says how many of
 * the group would be off, and for an approver who those people are, when they are in the approver's
 * own scope. The API leaves names out for an applicant.
 */
export function CoverageNote({ coverage, className }: Readonly<{ coverage: CoverageResult | null | undefined; className?: string }>) {
  const lines = coverageLines(coverage);
  if (lines.length === 0) return null;
  return (
    <div className={cn("grid gap-1 rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning-ink", className)} role="note" data-testid="coverage-note">
      {lines.slice(0, 3).map((l) => (
        <p key={l.date} className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {l.text}
            {l.names && <span className="block text-muted-foreground">{l.names}</span>}
          </span>
        </p>
      ))}
      {lines.length > 3 && <p className="pl-5">and {lines.length - 3} more {lines.length - 3 === 1 ? "day" : "days"}.</p>}
      <p className="pl-5 text-muted-foreground">Coverage warning ({thresholdText(coverage!.threshold)} of the group off). For information only: it does not block anything.</p>
    </div>
  );
}
