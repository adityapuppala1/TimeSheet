/**
 * "Needs attention": one compact, ranked row per person (most serious first), five by default.
 * A row opens to show the dates behind its badges, and has its own button that opens the same person
 * dialog Who's in uses. The unexplained dates are the guard list for the selected period; the late
 * count and the repeated short days (worked hours on) come from the period's overview.
 */
import "../../phone/team/team.css";
import { Activity, CalendarRange, CalendarSearch, ChevronDown, Clock, Hourglass, PartyPopper, Scale, UserRound } from "lucide-react";
import { bandVariant, patternDateLines } from "../../../lib/absence-insights";
import { useState } from "react";
import { guardDay } from "../../../lib/punch-leave-guards";
import { REPEATED_SHORT_DAYS } from "../../../lib/work-hours";
import { daysText, type AttentionRow } from "../../../lib/attendance-insights";
import { openLateMarksText } from "../../../lib/late-marks";
import { cn } from "../../../lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { PersonAvatar } from "../attendance-ui";

const DEFAULT_SHOWN = 5;

function AttentionItem({ row, lateness, onOpenPerson, opening }: Readonly<{ row: AttentionRow; lateness: boolean; onOpenPerson: (row: AttentionRow) => void; opening: boolean }>) {
  const [open, setOpen] = useState(false);
  const un = row.unexplainedDates.length;
  const late = lateness ? (row.lateDays ?? 0) : 0;
  const short = row.shortDays != null && row.shortDays >= REPEATED_SHORT_DAYS ? row.shortDays : 0;
  const marks = openLateMarksText(row.lateMarks);
  const panelId = `attention-${row.userId}`;
  const pattern = row.patternDates ?? [];
  const canOpen = un > 0 || pattern.length > 0;
  const header = (
    <>
      <PersonAvatar name={row.name} avatarUrl={row.avatarUrl} className="h-8 w-8" />
      <span className="grid min-w-0 flex-1 text-left">
        <span className="truncate text-sm font-medium">{row.name}</span>
        {row.subtitle && <span className="truncate text-xs text-muted-foreground">{row.subtitle}</span>}
      </span>
      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {un > 0 && (
          <Badge variant="destructive" className="gap-1 tabular-nums">
            <CalendarSearch className="h-3 w-3" aria-hidden="true" />
            {un} unexplained
          </Badge>
        )}
        {row.absenceBand && (
          <Badge variant={bandVariant(row.absenceBand.level)} className="gap-1 tabular-nums" title="Absence score (Bradford factor), last 52 weeks: a prompt for a conversation, not a decision">
            <Activity className="h-3 w-3" aria-hidden="true" />
            {row.absenceBand.label}
            {row.absenceScore != null ? ` · ${row.absenceScore}` : ""}
          </Badge>
        )}
        {pattern.length > 0 && (
          <Badge variant="warning" className="gap-1">
            <CalendarRange className="h-3 w-3" aria-hidden="true" />
            Pattern: around weekends/holidays
          </Badge>
        )}
        {marks && (
          <Badge variant="warning" className="gap-1 tabular-nums" title="Late-mark proposals waiting for a decision (Team, Late marks)">
            <Scale className="h-3 w-3" aria-hidden="true" />
            {marks}
          </Badge>
        )}
        {late > 0 && (
          <Badge variant="warning" className="gap-1 tabular-nums">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {late} late
          </Badge>
        )}
        {short > 0 && (
          <Badge variant="warning" className="gap-1 tabular-nums">
            <Hourglass className="h-3 w-3" aria-hidden="true" />
            {short} short {short === 1 ? "day" : "days"}
          </Badge>
        )}
        {canOpen && <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />}
      </span>
    </>
  );
  return (
    <li className="min-w-0 rounded-lg border border-border">
      <div className="flex min-w-0 items-center gap-1 pr-1.5">
        {canOpen ? (
          <button type="button" className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2.5 hover:bg-muted/50" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
            {header}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 p-2.5">{header}</div>
        )}
        <Button type="button" variant="ghost" size="sm" className="shrink-0 gap-1" disabled={opening} aria-label={`Open ${row.name}'s attendance details`} onClick={() => onOpenPerson(row)}>
          <UserRound className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">{opening ? "Opening…" : "Details"}</span>
        </Button>
      </div>
      {open && canOpen && (
        <div id={panelId} className="grid gap-1.5 border-t border-border px-2.5 py-2">
          {un > 0 && (
            <>
              <p className="text-xs text-muted-foreground">No punch, no leave and no reason on these {daysText(un)}:</p>
              <ul className="flex flex-wrap gap-1">
                {row.unexplainedDates.map((d) => (
                  <li key={d}>
                    <Badge variant="warning" className="tabular-nums">
                      {guardDay(d)}
                    </Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
          {pattern.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">Counted absences around weekends or holidays (a prompt for a conversation, not a decision):</p>
              <ul className="flex flex-wrap gap-1">
                {patternDateLines(pattern).map((line) => (
                  <li key={line}>
                    <Badge variant="muted">{line}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </li>
  );
}

export function NeedsAttentionList({ rows, lateness, windowDays, onOpenPerson, openingId }: Readonly<{ rows: readonly AttentionRow[]; lateness: boolean; windowDays: number; onOpenPerson: (row: AttentionRow) => void; openingId: string | null }>) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-border p-4 text-sm" data-testid="needs-attention-empty">
        <PartyPopper className="h-5 w-5 shrink-0 text-success-ink" aria-hidden="true" />
        <p>
          <span className="font-medium">Everyone is accounted for.</span>{" "}
          <span className="text-muted-foreground">Every past working day in the last {windowDays} days has a punch, leave or a reason.</span>
        </p>
      </div>
    );
  }
  const shown = all ? rows : rows.slice(0, DEFAULT_SHOWN);
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1.5" data-testid="needs-attention">
        {shown.map((r) => (
          <AttentionItem key={r.userId} row={r} lateness={lateness} onOpenPerson={onOpenPerson} opening={openingId === r.userId} />
        ))}
      </ul>
      {rows.length > DEFAULT_SHOWN && (
        <Button variant="ghost" size="sm" className="justify-self-start" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all (${rows.length})`}
        </Button>
      )}
    </div>
  );
}
