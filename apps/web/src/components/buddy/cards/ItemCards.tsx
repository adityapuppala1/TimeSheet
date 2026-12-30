/**
 * WHAT: small cards under the text of a message, for its links to tickets, projects and sprints. What a card says is the server's answer for the
 * person looking at it (lib/buddy/item-cards.ts), never something that came with the message.
 *
 * ONE SIZE in every state, so that the list of messages does not move while a card loads, and does not tell from its size what was found.
 */
import { FolderKanban, Ticket, Timer } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import type { BuddyCard } from "@timesheet/shared";
import { dueText } from "../../../lib/buddy/format";
import { useItemCard, type CardShown } from "../../../lib/buddy/item-cards";
import { itemLinks, type ItemLink } from "../../../lib/buddy/item-links";
import { useBuddy } from "../../../lib/buddy/store";
import { SPRINT_STATUS_LABEL, sprintRange } from "../../../lib/sprints";
import { STATUS_VARIANT } from "../../../lib/ticket-visuals";
import { cn } from "../../../lib/utils";
import { Badge, type BadgeProps } from "../../ui/badge";

/** Has it been on screen? True where the browser cannot tell. */
function useInView(box: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!box.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setInView(entries.at(-1)!.isIntersecting));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [box]);
  return inView;
}

type OpenCard = Exclude<BuddyCard, { state: "NONE" }>;
const SPRINT_TONE = { PLANNED: "outline", ACTIVE: "default", COMPLETED: "secondary" } as const;

interface Look {
  icon: typeof Ticket;
  what: string;
  head: string;
  tag?: { text: string; variant: BadgeProps["variant"] };
  title?: string;
  line: string;
}
function lookOf(card: OpenCard): Look {
  if (card.kind === "project") return { icon: FolderKanban, what: "Project", head: card.key, title: card.name, line: "Project" };
  if (card.kind === "sprint") return { icon: Timer, what: "Sprint", head: "Sprint", tag: { text: SPRINT_STATUS_LABEL[card.status], variant: SPRINT_TONE[card.status] }, title: card.name, line: sprintRange(card.startDate, card.endDate) };
  // What is done has no day to look out for.
  const due = card.dueAt && card.status !== "RESOLVED" && card.status !== "CLOSED" ? `, ${dueText(card.dueAt)}` : "";
  return { icon: Ticket, what: "Ticket", head: card.key, tag: { text: card.status.replace("_", " "), variant: STATUS_VARIANT[card.status] }, title: card.title, line: `${card.assignee ?? "Not assigned"}${due}` };
}

/** On the page's own colour: on the grey one the words of a status are below 4.5:1. */
const BOX = "flex h-[5.25rem] w-[19rem] max-w-full min-w-0 flex-col justify-center rounded-lg border border-border bg-background px-3 text-sm";
const Quiet = ({ children, state }: Readonly<{ children?: ReactNode; state: string }>) => (
  <div className={cn(BOX, "text-muted-foreground")} data-card={state}>
    {children}
  </div>
);

function CardBody({ link, card }: Readonly<{ link: ItemLink; card: CardShown }>) {
  if (card === "loading") {
    return (
      <Quiet state="loading">
        <span className="sr-only">Loading the linked item</span>
        <span aria-hidden="true" className="mb-2 h-3 w-1/3 rounded-sm bg-foreground/10" />
        <span aria-hidden="true" className="h-3 w-3/4 rounded-sm bg-foreground/10" />
      </Quiet>
    );
  }
  if (card === "failed") return <Quiet state="failed">This item can't be shown at the moment.</Quiet>;
  if (card.state === "NONE") return <Quiet state="none">You can't open this item, or it no longer exists.</Quiet>;
  const look = lookOf(card);
  return (
    <Link to={link.path} data-card="open" className={cn(BOX, "focus-ring border-l-4 border-l-primary text-left no-underline hover:border-primary")}>
      <span className="flex min-w-0 items-center gap-1.5">
        <look.icon className="h-4 w-4 shrink-0 text-(--buddy-ink)" aria-hidden="true" />
        {look.what !== look.head && <span className="sr-only">{look.what}</span>}
        <span className="min-w-0 truncate font-bold">{look.head}</span>
        {look.tag && <Badge variant={look.tag.variant} className="ml-auto shrink-0 px-2">{look.tag.text}</Badge>}
      </span>
      <span className="truncate font-medium">{look.title}</span>
      <span className="truncate text-muted-foreground">{look.line}</span>
    </Link>
  );
}

function ItemCard({ link, inView }: Readonly<{ link: ItemLink; inView: boolean }>) {
  return <CardBody link={link} card={useItemCard({ kind: link.kind, id: link.id }, inView)} />;
}

function Cards({ links }: Readonly<{ links: ItemLink[] }>) {
  const box = useRef<HTMLDivElement>(null);
  const inView = useInView(box);
  return (
    <div ref={box} className="mt-2 grid min-w-0 max-w-full gap-1.5" data-item-cards>
      {links.map((link) => (
        <ItemCard key={`${link.kind}:${link.id}`} link={link} inView={inView} />
      ))}
    </div>
  );
}

/** Nothing at all while the switch is off, or where there is no such link. */
export function ItemCards({ html }: Readonly<{ html: string | null }>) {
  const on = useBuddy((s) => Boolean(s.status?.can.linkCards));
  const links = useMemo(() => (on ? itemLinks(html) : []), [on, html]);
  return links.length ? <Cards links={links} /> : null;
}
