/** WHAT: "My work" on a phone. The queue and its buckets are those of pages/MyWork.tsx, which hands in the data and the cards under it. */
import { permissions, type TicketPriority } from "@timesheet/shared";
import { CheckCircle2, Diamond, ListChecks, Lock, MessageSquare, Ticket } from "lucide-react";
import type { ReactNode } from "react";
import type { AssignedCommentItem, MyWork, MyWorkItem } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { QueryError } from "../../QueryState";
import { Progress } from "../../ui/progress";
import { Skeleton } from "../../ui/skeleton";
import { PhoneHero, PhoneItem, PhoneList, PhoneSection, Pill } from "../kit";
import { dayOf, heroLine } from "./mywork";
import { PRIORITY_TONE, PRIORITY_WORD } from "../ticket/words";
import "./work.css";

const priorityWord = (item: MyWorkItem) => PRIORITY_WORD[item.priority as TicketPriority] ?? item.priority;
const dateWord = (item: MyWorkItem) => item.deadline && `${item.endDate ? "Planned" : "SLA"} ${dayOf(item.deadline)}`;

function Milestone({ item }: Readonly<{ item: MyWorkItem }>) {
  return item.isMilestone ? <Diamond role="img" aria-label="Milestone" className="mr-1 inline size-3.5 text-plan-today" /> : null;
}

function Card({ item, onOpen }: Readonly<{ item: MyWorkItem; onOpen: (id: string) => void }>) {
  const priority = item.priority as TicketPriority;
  return (
    <li className="pw-row pw-row-link">
      <div className="flex items-center justify-between gap-2">
        <span className="pw-key"><Milestone item={item} />{item.key}</span>
        <Pill tone={PRIORITY_TONE[priority] ?? "plain"}>{priorityWord(item)}</Pill>
      </div>
      <button type="button" className="pw-open focus-ring" onClick={() => onOpen(item.id)}>{item.title}</button>
      <span className="pw-meta">
        {[item.project?.name, item.statusLabel, dateWord(item)].filter(Boolean).join(" · ")}
      </span>
      {item.blockers.length > 0 && (
        <span className="pw-meta flex items-center gap-1 text-warning"><Lock aria-hidden="true" className="size-3.5" />Blocked by {item.blockers.map((b) => b.key).join(", ")}</span>
      )}
      {item.progressPct !== null && item.progressPct > 0 && <Progress value={item.progressPct} className="h-1" aria-label={`${item.progressPct}% done`} />}
    </li>
  );
}

function Cards({ title, items, onOpen }: Readonly<{ title: string; items: MyWorkItem[]; onOpen: (id: string) => void }>) {
  if (!items.length) return null;
  return (
    <PhoneSection title={title} end={<span className="text-muted-foreground tabular-nums">{items.length}</span>}>
      <ul className="phone-list">{items.map((item) => <Card key={item.id} item={item} onOpen={onOpen} />)}</ul>
    </PhoneSection>
  );
}

/** The line under a later item: what the cards above say with pills and a bar. */
function RowText({ item }: Readonly<{ item: MyWorkItem }>) {
  const progress = item.progressPct ? `${item.progressPct}% done` : null;
  return (
    <>
      {[item.key, item.project?.name, priorityWord(item), item.statusLabel, dateWord(item), progress].filter(Boolean).join(" · ")}
      {item.blockers.length > 0 && <span className="block text-warning">Blocked by {item.blockers.map((b) => b.key).join(", ")}</span>}
    </>
  );
}

function Rows({ title, items, onOpen }: Readonly<{ title: string; items: MyWorkItem[]; onOpen: (id: string) => void }>) {
  if (!items.length) return null;
  return (
    <PhoneSection title={title} end={<span className="text-muted-foreground tabular-nums">{items.length}</span>}>
      <PhoneList>
        {items.map((item) => (
          <PhoneItem
            key={item.id}
            icon={ListChecks}
            title={<><Milestone item={item} />{item.title}</>}
            text={<RowText item={item} />}
            onClick={() => onOpen(item.id)}
          />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

function Comments({ items, onOpen }: Readonly<{ items: AssignedCommentItem[]; onOpen: (id: string) => void }>) {
  if (!items.length) return null;
  return (
    <PhoneSection title="Comments assigned to you" end={<span className="text-muted-foreground tabular-nums">{items.length}</span>}>
      <PhoneList>
        {items.map((c) => (
          <PhoneItem key={c.id} icon={MessageSquare} title={c.ticketTitle} text={`${c.ticketKey}, ${c.author.name}: ${c.excerpt}`} onClick={() => onOpen(c.ticketId)} />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

function Queue({ data, onOpen }: Readonly<{ data: MyWork; onOpen: (id: string) => void }>) {
  if (data.counts.total === 0) {
    return (
      <div className="phone-card mt-4 grid gap-1.5 text-center">
        <CheckCircle2 aria-hidden="true" className="mx-auto size-8 text-success" />
        <p className="font-semibold">No project work assigned to you right now</p>
        <p className="text-muted-foreground">Tasks and issues assigned to you on projects show up here automatically.</p>
      </div>
    );
  }
  return (
    <>
      <Comments items={data.assignedComments ?? []} onOpen={onOpen} />
      <Cards title="Overdue" items={data.overdue} onOpen={onOpen} />
      <Cards title="Due today" items={data.today} onOpen={onOpen} />
      <Rows title="Later this week" items={data.thisWeek} onOpen={onOpen} />
      <Cards title="Blocked" items={data.blocked} onOpen={onOpen} />
      <Rows title="Later" items={data.later} onOpen={onOpen} />
    </>
  );
}

export function PhoneMyWork({ data, loading, failed, onRetry, onOpen, children }: Readonly<{ data: MyWork | undefined; loading: boolean; failed: boolean; onRetry: () => void; onOpen: (id: string) => void; children: ReactNode }>) {
  const tickets = useAuthStore((s) => s.user?.permissions.includes(permissions.TICKETS_VIEW));
  return (
    <div className="pw-work">
      <PhoneHero title="My work" text={heroLine(data)} />
      {loading && (
        <div className="mt-4 grid gap-3" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}
      {failed && <div className="mt-4"><QueryError what="your work queue" onRetry={onRetry} /></div>}
      {!failed && data && <Queue data={data} onOpen={onOpen} />}
      {tickets && (
        <PhoneSection title="Tickets">
          <PhoneList>
            <PhoneItem icon={Ticket} title="All tickets and the board" to="/app/tickets" />
          </PhoneList>
        </PhoneSection>
      )}
      <div className="phone-section grid gap-3">{children}</div>
    </div>
  );
}
