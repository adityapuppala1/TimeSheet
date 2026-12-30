/** WHAT: the figures of Buddy Chat: how it is used, how it runs, and the space it takes. Totals only, as the server sends them. */
import { Database, HeartPulse, KeyRound, MessageSquare, Moon, RefreshCw, Send, Timer, Users, UsersRound, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { BuddyDashboard } from "@timesheet/shared";
import { cleanUpText, comparedHint, comparedTrend, deliveryText, durationText, figureText, KEYS_TEXT, momentText, NOT_KNOWN, peopleHint, peopleTrend, storageText, totalText } from "../../../lib/buddy-dashboard";
import { cn } from "../../../lib/utils";
import { StatCard } from "../../ui/stat-card";

const icon = (Icon: LucideIcon) => <Icon className="h-4 w-4" aria-hidden="true" />;

function Group({ title, note, children }: Readonly<{ title: string; note?: string; children: ReactNode }>) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-2">
      <h4 className="font-semibold">{title}{note && <span className="ml-2 text-xs font-normal text-muted-foreground">{note}</span>}</h4>
      {children}
    </section>
  );
}
const TILES = "grid min-w-0 grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4";

function Use({ data }: Readonly<{ data: BuddyDashboard }>) {
  const { use } = data;
  return (
    <Group title="Use" note={`${figureText(use.people)} people may use it. Totals end yesterday.`}>
      <div className={TILES}>
        <StatCard label="Active today" icon={icon(Users)} value={figureText(use.today.count)} hint={`So far. ${peopleHint(use.today, "All of yesterday")}`} />
        <StatCard label="Active, 7 days" icon={icon(Users)} value={figureText(use.week.count)} trend={peopleTrend(use.week)} hint={peopleHint(use.week, "7 days before")} />
        <StatCard label="Active, 30 days" icon={icon(Users)} value={figureText(use.month.count)} trend={peopleTrend(use.month)} hint={peopleHint(use.month, "30 days before")} />
        <StatCard label="Messages" icon={icon(MessageSquare)} value={totalText(use.messages.now)} trend={comparedTrend(use.messages, null)} hint={comparedHint(use.messages)} />
        <StatCard label="Direct chats" icon={icon(MessageSquare)} value={figureText(use.directChats)} hint="With at least one message." />
        <StatCard label="Groups" icon={icon(UsersRound)} value={figureText(use.groups)} hint={`Nothing new for 30 days: ${figureText(use.quietGroups).toLowerCase()}.`} />
      </div>
    </Group>
  );
}

function Health({ data }: Readonly<{ data: BuddyDashboard }>) {
  const { health } = data;
  const cleanUp = cleanUpText(health.cleanUp);
  const now = health.deliveryNow;
  const keysBad = health.keys === "WRONG" || health.keys === "MISSING";
  return (
    <Group title="Health">
      <div className={TILES}>
        <StatCard label="Live now" icon={icon(HeartPulse)} value={figureText(health.connections)} hint="Open connections. One person can have several." />
        <StatCard label="Delivery" icon={icon(Timer)} value={now ? durationText(now.most) : NOT_KNOWN} hint={now ? `95 of 100 messages in the last hour. Half: ${durationText(now.half)}.` : "No message in the last hour, or not measured."} />
        <StatCard label="Failed sends" icon={icon(Send)} value={totalText(health.failedSends.now)} trend={comparedTrend(health.failedSends, false)} hint={comparedHint(health.failedSends)} />
        <StatCard label="Reconnects" icon={icon(RefreshCw)} value={totalText(health.reconnects.now)} trend={comparedTrend(health.reconnects, false)} hint={comparedHint(health.reconnects)} />
        <StatCard label="Clean-up" icon={icon(Moon)} value={cleanUp.value} tone={health.cleanUp && !health.cleanUp.ok ? "destructive" : "default"} hint={cleanUp.hint} />
        <StatCard label="Server keys" icon={icon(KeyRound)} value={health.keys ? KEYS_TEXT[health.keys] : NOT_KNOWN} tone={keysBad ? "destructive" : "default"} />
      </div>
      <p className="text-xs text-muted-foreground">{`Delivery in ${data.days} days: ${deliveryText(health.delivery.now).toLowerCase()}. Period before: ${deliveryText(health.delivery.before).toLowerCase()}.`}</p>
    </Group>
  );
}

function Storage({ storage }: Readonly<{ storage: BuddyDashboard["storage"] }>) {
  const { percent, warnPercent } = storage;
  const text = storageText(storage);
  const measured = storage.measuredAt ? `, ${momentText(storage.measuredAt)}` : "";
  let color = "bg-(--chart-1)";
  if (percent !== null && percent >= warnPercent) color = percent >= 100 ? "bg-destructive" : "bg-warning";
  return (
    <Group title="Storage">
      <div className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3 sm:p-4">
        <p className="flex items-center gap-2 font-semibold">{icon(Database)} {text}</p>
        {percent !== null && (
          <div className="relative h-3 rounded-full bg-muted ring-1 ring-border" role="meter" aria-label="Storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)} aria-valuetext={text}>
            <span className={cn("block h-full rounded-full", color)} style={{ width: `${Math.min(100, Math.max(percent, 1))}%` }} />
            <span className="absolute -inset-y-1 w-0.5 bg-foreground" style={{ left: `${warnPercent}%` }} aria-hidden="true" />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {`An estimate from the size of the database${measured}. What was deleted can still count for a while. `}
          {percent === null ? "What the plan includes is not known." : `The line marks ${warnPercent}%, where an alert is sent.`}
        </p>
      </div>
    </Group>
  );
}

export const Figures = ({ data }: Readonly<{ data: BuddyDashboard }>) => (
  <>
    <Use data={data} />
    <Health data={data} />
    <Storage storage={data.storage} />
  </>
);
