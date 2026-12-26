/** My week, my swaps and the published week of my team. One row per day, built for a phone first. */
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, CircleCheck, Info } from "lucide-react";
import { useState } from "react";
import { rosterWeekDays, type RosterMyDay, type RosterMyWeek } from "@timesheet/shared";
import { ROSTER_KEY, rosterApi } from "../../../lib/roster-api";
import { HrLoadError, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { dayOfMonth, dayText, publishedText, timesWords, weekdayShort } from "./logic";
import { AskedOfMe, MySwaps, SwapSheet } from "./Swaps";

const publishedOn = (at?: string | null) => (at ? `Published ${new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : "Published");

/** What a day of mine reads as. A holiday and approved leave win over a rostered shift. */
function dayWords(day: RosterMyDay): { name: string; detail: string } {
  if (day.holiday) return { name: "Holiday", detail: day.holidayName ?? "" };
  if (day.away === "FULL") return { name: "Away", detail: "Approved leave" };
  const half = day.away === "HALF" ? " · half day away" : "";
  if (day.cell) {
    const { name, times } = publishedText(day.cell);
    return { name, detail: `${times}${half}` };
  }
  if (!day.usual.working) return { name: "Day off", detail: "No work" };
  return { name: "Usual", detail: `${day.usual.shift ? timesWords(day.usual.shift) : "Normal hours"}${half}` };
}

export function MyRoster({ week, on }: Readonly<{ week: string | undefined; on: boolean }>) {
  const mine = useQuery({ queryKey: [...ROSTER_KEY, "my", week ?? "now"], queryFn: () => rosterApi.my(week), retry: false });
  const swaps = useQuery({ queryKey: [...ROSTER_KEY, "swaps", "mine"], queryFn: () => rosterApi.swaps("mine"), retry: false });
  const [asking, setAsking] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (mine.isLoading) return <Skeleton className="h-96 w-full" />;
  if (mine.isError) return <HrLoadError error={mine.error} fallback="Your week could not be loaded." onRetry={() => mine.refetch()} />;
  const data = mine.data!;
  const items = swaps.data?.items ?? [];
  const published = data.days.some((d) => d.cell !== null);
  const asked = items.filter((s) => s.can.answer);
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-4">
        {notice && (
          <p role="status" className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm">
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>{notice}</span>
          </p>
        )}
        {!published && (
          <p className="flex items-start gap-2 rounded-lg border border-border bg-primary/5 px-3 py-2 text-sm">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>No roster is published for this week. These are your usual shifts.</span>
          </p>
        )}
        {asked.map((s) => (
          <AskedOfMe key={s.id} swap={s} onDone={(agreed) => setNotice(agreed ? "You agreed. Waiting for your manager." : "You said no. Nothing changes.")} />
        ))}
        <section className={HR_CARD_CLASS} aria-label="My week">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">My week</h2>
            <Badge variant={published ? "success" : "secondary"}>{published ? publishedOn(data.publishedAt) : "Usual shifts"}</Badge>
          </div>
          <ul className="grid min-w-0">
            {data.days.map((d) => {
              const words = dayWords(d);
              return (
                <li key={d.date} className="flex min-w-0 items-center gap-3 border-b border-border py-2 last:border-0">
                  <div className="w-10 shrink-0 text-center">
                    <span className="block text-xs text-muted-foreground">{weekdayShort(d.date)}</span>
                    <span className="block text-base font-bold tabular-nums">{dayOfMonth(d.date)}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{words.name}</p>
                    <p className="text-xs text-muted-foreground">{words.detail}</p>
                  </div>
                  {on && d.canSwap && (
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Ask to swap ${dayText(d.date)}`} onClick={() => setAsking(d.date)}>
                      <ArrowLeftRight className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      Ask to swap
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
      <div className="grid min-w-0 gap-4">
        {swaps.isError ? <HrLoadError error={swaps.error} fallback="Your swaps could not be loaded." onRetry={() => swaps.refetch()} /> : <MySwaps swaps={items} />}
        {published && data.team.length > 0 && <TeamWeek data={data} />}
      </div>
      {asking && (
        <SwapSheet
          date={asking}
          onClose={() => setAsking(null)}
          onSent={(to) => {
            setAsking(null);
            setNotice(`Sent to ${to}. Your shift stays as it is until the manager approves.`);
          }}
        />
      )}
    </div>
  );
}

function short(name: string): string {
  return name.slice(0, 3);
}

function TeamWeek({ data }: Readonly<{ data: RosterMyWeek }>) {
  const dates = rosterWeekDays(data.weekStart);
  const rows = [{ id: "me", name: "You", cells: data.days.map((d) => d.cell) }, ...data.team.map((p) => ({ id: p.id, name: p.name.split(" ")[0]!, cells: dates.map((date) => p.days.find((d) => d.date === date)?.cell ?? null) }))];
  return (
    <section className={HR_CARD_CLASS} aria-label="Team this week">
      <h2 className="text-sm font-semibold">Team this week</h2>
      <div className="relative max-w-full overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="p-1 text-left">Person</th>
              {dates.map((d) => (
                <th key={d} scope="col" className="p-1 text-center">
                  <span aria-hidden="true">{weekdayShort(d).charAt(0)}<br />{dayOfMonth(d)}</span>
                  <span className="sr-only">{dayText(d)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-border last:border-0">
                <th scope="row" className="p-1 text-left font-semibold">{r.name}</th>
                {r.cells.map((cell, i) => {
                  let text = "-";
                  if (cell) text = cell.kind === "OFF" ? "Off" : short(cell.shift.name);
                  return <td key={dates[i]} className="p-1 text-center" title={cell ? publishedText(cell).name : "Not published"}>{text}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Only published shifts and days off. Leave is not shown.</p>
    </section>
  );
}
