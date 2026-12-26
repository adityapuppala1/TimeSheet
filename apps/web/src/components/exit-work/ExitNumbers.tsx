/** People > Exits > Numbers (mockup screen 4). Groups under five arrive already hidden; the page only draws them. */
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { BarChart3, CalendarClock, Clock, DoorOpen, Download, EyeOff, Percent, RotateCcw, Users, Wallet, CircleCheck, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { HR_EXIT_THEMES_NOTE, type HrExitNearest, type HrExitNumbers, type HrHiddenCounts } from "@timesheet/shared";
import { attritionText, counted, monthName, periodsBack } from "../../lib/hr-exit-numbers";
import { daysBetween, exitMessage, shortDay } from "../../lib/hr-exit-work";
import { hrExitWorkApi, HR_EXIT_WORK_KEY } from "../../services/hr-exit-work-api";
import { HrLoadError, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState, HrStatTile } from "../people/ui";
import { SupportAiCard } from "../support/support-ui";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { Tag, WorkCard } from "./exit-ui";

export const numbersKey = (to: string | null) => [...HR_EXIT_WORK_KEY, "numbers", to ?? "last"] as const;

export function ExitNumbers() {
  const id = useId();
  const [to, setTo] = useState<string | null>(null);
  const latest = useQuery({ queryKey: numbersKey(null), queryFn: () => hrExitWorkApi.numbers(null), retry: false });
  const q = useQuery({ queryKey: numbersKey(to), queryFn: () => hrExitWorkApi.numbers(to), retry: false, placeholderData: keepPreviousData });
  const csv = useMutation({ mutationFn: (month: string) => hrExitWorkApi.numbersCsv(month), onSuccess: () => toast.success("Download started"), onError: (e) => toast.error("Could not download the file", { description: exitMessage(e) }) });
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading exit numbers" />;
  const n = q.data;
  if (!n) return <HrLoadError error={q.error} fallback="The exit numbers could not be loaded." onRetry={() => q.refetch()} />;
  const periods = periodsBack(latest.data?.to ?? n.to);
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-2">
        <p className="text-sm text-muted-foreground">{`Twelve months, ${monthName(n.from)} to ${monthName(n.to)}.`}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Label htmlFor={id} className="sr-only">Twelve months ending</Label>
          <select id={id} className={`${HR_SELECT_CLASS} !w-auto`} value={to ?? n.to} onChange={(e) => setTo(e.target.value)}>
            {periods.map((p) => <option key={p} value={p}>{`To ${monthName(p)}`}</option>)}
          </select>
          {n.can.export && (
            <Button variant="outline" className="min-h-[44px]" disabled={csv.isPending} onClick={() => csv.mutate(n.to)}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Download CSV
            </Button>
          )}
        </div>
      </div>
      {n.leavers === 0 ? (
        <HrEmptyState icon={Users} title="Nobody left in these twelve months" description="Choose another period, or come back after the first exit is completed." />
      ) : (
        <Figures n={n} />
      )}
    </div>
  );
}

function Bars({ title, data, unit, order }: Readonly<{ title: string; data: HrHiddenCounts; unit: string; order: number }>) {
  const items = data.others === null ? data.items : [...data.items, { name: "Others", count: data.others }];
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <WorkCard title={title} order={order} badge={data.others === null ? undefined : <Tag tone="info">Small groups combined</Tag>}>
      {items.length === 0 && <p className="text-sm text-muted-foreground">{`No ${unit} are recorded for these leavers.`}</p>}
      <ul className="grid min-w-0 gap-2">
        {items.map((i) => (
          <li key={i.name} className="grid min-w-0 grid-cols-[minmax(0,8rem)_minmax(0,1fr)_2rem] items-center gap-2 text-sm">
            <span className="break-words">{i.name}</span>
            <span aria-hidden="true" className="h-3 rounded-sm bg-muted">
              <span className="block h-3 rounded-sm bg-primary" style={{ width: `${(i.count / max) * 100}%` }} />
            </span>
            <span className="text-right tabular-nums">{i.count}</span>
          </li>
        ))}
      </ul>
      {data.others !== null && <p className="text-xs text-muted-foreground">{`“Others” holds the ${unit} with fewer than five people each, so that nobody can be recognised.`}</p>}
    </WorkCard>
  );
}

function Figures({ n }: Readonly<{ n: HrExitNumbers }>) {
  const hidden = n.reasons.hidden || n.departments.hidden;
  return (
    <>
      <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
        <HrStatTile label="Attrition" value={attritionText(n.attritionTenths)} icon={<Percent className="h-4 w-4" />} hint={`${counted(n.leavers, "leaver", "leavers")}, average ${n.averageHeadcount} people`} />
        {!hidden && <HrStatTile label="Resigned" value={n.resigned} icon={<DoorOpen className="h-4 w-4" />} hint={`of ${counted(n.leavers, "leaver", "leavers")}`} />}
        {!hidden && <HrStatTile label="Left within a year" value={n.early} icon={<CalendarClock className="h-4 w-4" />} hint="of joining" />}
        <HrStatTile label="Settled on time" value={`${n.settlement.onTime} of ${n.settlement.measured}`} icon={<Wallet className="h-4 w-4" />} hint="exits with both dates" />
      </div>
      {hidden ? (
        <HrEmptyState icon={EyeOff} title="There are fewer than five people here" description="Reasons, departments and themes are not shown for this period, so nobody can be recognised." />
      ) : (
        <>
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
            <Bars title="Why people left" data={n.reasons} unit="reasons" order={1} />
            <Bars title="Which department" data={n.departments} unit="departments" order={2} />
          </div>
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
            {n.can.themes && <Themes key={n.to} to={n.to} />}
            <RightNow n={n} />
          </div>
        </>
      )}
    </>
  );
}

function Themes({ to }: Readonly<{ to: string }>) {
  const run = useMutation({ mutationFn: () => hrExitWorkApi.themes(to) });
  const data = run.data;
  const ask = () => run.mutate();
  return (
    <SupportAiCard title="Themes in exit interviews" order={3} source={HR_EXIT_THEMES_NOTE}
      actions={
        <Button variant="outline" className="min-h-[44px]" disabled={run.isPending} onClick={ask}>
          {data || run.isError ? <RotateCcw className="h-4 w-4" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
          {data || run.isError ? "Try again" : "Group the interviews"}
        </Button>
      }
    >
      {run.isPending && <Skeleton className="h-20 w-full" aria-busy="true" aria-label="Grouping the interviews" />}
      {run.isError && <p role="alert" className="text-sm text-destructive">{exitMessage(run.error, "The themes could not be made.")}</p>}
      {data && data.themes === null && <p className="text-sm">Fewer than five interviews have text, so nothing was sent to AI.</p>}
      {data?.themes && (
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          {data.themes.map((t) => (
            <li key={t.title}>
              <span className="font-semibold">{`${t.title}.`}</span> {t.often ? "Said by five people or more." : "Mentioned more than once."} {t.detail}
            </li>
          ))}
        </ul>
      )}
    </SupportAiCard>
  );
}

/** ", today" or ", tomorrow" after a day that is near. */
function nearDay(today: string, day: string): string {
  const days = daysBetween(today, day);
  if (days === 0) return ", today";
  return days === 1 ? ", tomorrow" : "";
}

/** "Karan Malhotra, tomorrow" or "Karan Malhotra, 23 Dec". Empty for nobody. */
function nearestText(near: HrExitNearest | null | undefined, today: string, before = ""): string {
  if (!near) return "";
  return `${near.person.name}, ${before}${nearDay(today, near.day).slice(2) || shortDay(near.day)}`;
}

function RightNow({ n }: Readonly<{ n: HrExitNumbers }>) {
  const { now, nearest, nextSettlements: next, today } = n;
  const lines = [
    { icon: DoorOpen, text: counted(now.open, "open exit", "open exits"), hint: now.lastDayThisMonth > 0 ? `${now.lastDayThisMonth} with a last day this month` : "", to: "" },
    { icon: Wallet, text: `${counted(now.settlementDueIn7Days, "settlement", "settlements")} due in 7 days`, hint: nearestText(nearest?.settlementDue, today), to: now.settlementDueIn7Days > 0 ? "?view=settlement" : "" },
    { icon: now.settlementOverdue > 0 ? Clock : CircleCheck, text: now.settlementOverdue > 0 ? counted(now.settlementOverdue, "overdue settlement", "overdue settlements") : "No overdue settlement", hint: nearestText(nearest?.settlementOverdue, today, "due "), to: now.settlementOverdue > 0 ? "?view=settlement" : "" },
    { icon: BarChart3, text: now.clearanceLate === 1 ? "1 clearance is late" : `${now.clearanceLate} clearances are late`, hint: nearestText(nearest?.clearanceLate, today, "last day "), to: now.clearanceLate > 0 ? "?view=clearance" : "" }
  ];
  return (
    <WorkCard title="Right now" order={4}>
      <ul className="grid min-w-0 divide-y divide-border">
        {lines.map((l) => (
          <li key={l.text} className="flex min-h-[44px] min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
              <l.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                {l.text}
                {l.hint && <span className="block text-xs font-normal text-muted-foreground">{l.hint}</span>}
              </span>
            </span>
            {l.to && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to={`/app/people/exits${l.to}`} aria-label={`Open: ${l.text}`}>Open</Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
      {next.length > 0 && (
        <>
          <h3 className="text-sm font-semibold">Next settlements</h3>
          <ul className="grid min-w-0 divide-y divide-border">
            {next.map((s) => (
              <li key={s.exitId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words text-sm">{`${s.person.name}, due ${shortDay(s.dueOn)}${nearDay(today, s.dueOn)}`}</span>
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={`/app/people/exits/${encodeURIComponent(s.exitId)}`} aria-label={`Open the exit of ${s.person.name}`}>Open</Link>
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </WorkCard>
  );
}
