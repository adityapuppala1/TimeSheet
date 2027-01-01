/**
 * Celebrations as profile cards in the phone design: today's people large (several make a swipe row),
 * then who is coming. A birthday has bunting, balloons and a cake; an anniversary a medal ring with the
 * years in it. A card opens the person's sheet with the note and the wishes; tapping a today portrait
 * throws the confetti again. Styles: cele.css.
 */
import { Cake, ChevronLeft, ChevronRight, Heart, Sparkles, Trophy } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { GoodNews } from "../objects/GoodNews";
import { PhoneSection } from "../kit";
import { Button } from "../../ui/button";
import { GitHubMark } from "../../ui/connector-marks";
import type { CelebrationPageItem } from "../../attendance/Celebrations";
import { fileUrl } from "../../../services/api";
import { inDaysLabel, milestoneLabel, nextUp, weekdayLabel } from "../../../lib/celebrations";
import { personHue, plainOccasion, slideAt } from "../../../lib/celebration-phone";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { githubHandle, profileInitials } from "../../ProfileCard";
import { CeleBurst } from "./CeleBurst";
import "./cele.css";

const nameOf = (i: CelebrationPageItem) => (i.isMe ? "You" : i.name);
const keyOf = (i: CelebrationPageItem) => `${i.userId}-${i.kind}-${i.date}`;
const hueOf = (i: CelebrationPageItem) => ({ "--cele-h": personHue(i.userId) }) as CSSProperties;
const jobOf = (i: CelebrationPageItem) => [i.designation, i.department].filter(Boolean).join(" · ");
/** The middle of the portrait, from the top of the card: where an anniversary bursts from. */
const MEDAL_Y = 132;

interface CardProps {
  item: CelebrationPageItem;
  today: string;
  onOpen: (i: CelebrationPageItem) => void;
}

function actionWords(item: CelebrationPageItem): string {
  if (item.isMe) return "Your wishes";
  return item.canWish ? "Send a wish" : "Read the wishes";
}

function Photo({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const src = fileUrl(item.avatarUrl);
  return <span className="cele-photo" aria-hidden="true">{src ? <img src={src} alt="" /> : profileInitials(item.name)}</span>;
}

/** The years inside the medal; a cup when the record has none. */
function Years({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const n = item.years ?? 0;
  if (n < 1) return <Trophy aria-hidden="true" />;
  return (
    <>
      <b>{n}</b>
      <small>{n === 1 ? "year" : "years"}</small>
    </>
  );
}

function Bunting() {
  return (
    <span className="cele-bunting" aria-hidden="true">
      {Array.from({ length: 11 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

function PartyDecor() {
  return (
    <>
      <Bunting />
      <span className="cele-balloon" data-at="1" aria-hidden="true" />
      <span className="cele-balloon" data-at="2" aria-hidden="true" />
      <span className="cele-balloon" data-at="3" aria-hidden="true" />
      <span className="cele-balloon" data-at="4" aria-hidden="true" />
    </>
  );
}

function MedalDecor() {
  return (
    <>
      <span className="cele-rays" aria-hidden="true" />
      <span className="cele-tails" aria-hidden="true">
        <i />
        <i />
      </span>
    </>
  );
}

function Stage({ item, onCheer }: Readonly<{ item: CelebrationPageItem; onCheer: () => void }>) {
  const party = item.kind === "BIRTHDAY";
  return (
    <div className="cele-stage">
      {party ? <PartyDecor /> : <MedalDecor />}
      <button type="button" className="cele-portrait" aria-label={`Celebrate again for ${item.name}`} onClick={onCheer}>
        {!party && (
          <span className="cele-ring" aria-hidden="true">
            <i />
            <i />
          </span>
        )}
        <Photo item={item} />
      </button>
      <span className="cele-seal" aria-hidden="true">{party ? <Cake /> : <Years item={item} />}</span>
    </div>
  );
}

/** Confetti once when the card's portrait comes into view, and again for a tap or a wish of one's own or another's. */
function useCheer(stage: RefObject<HTMLElement | null>, paused: boolean, wishCount: number) {
  const [run, setRun] = useState(0);
  const seen = useRef(wishCount);
  useEffect(() => {
    const el = stage.current;
    if (!el || paused || run > 0) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setRun(1);
      },
      { threshold: 0.7 }
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [stage, paused, run]);
  useEffect(() => {
    // The sheet covers the card: a wish sent there is cheered when it closes.
    if (paused) return;
    if (wishCount > seen.current) setRun((n) => n + 1);
    seen.current = wishCount;
  }, [paused, wishCount]);
  return { run, cheer: () => setRun((n) => n + 1) };
}

function Note({ item }: Readonly<{ item: CelebrationPageItem }>) {
  if (!item.message) {
    return item.messagePending ? (
      <p className="cele-note" role="status">
        <Sparkles aria-hidden="true" className="inline h-4 w-4 text-primary" /> <span className="ai-gradient-text">Writing a note…</span>
      </p>
    ) : null;
  }
  return (
    <div className="cele-note">
      <p className="line-clamp-3">{item.message.short}</p>
      {item.message.source === "AI" && (
        <span className="cele-ai">
          <Sparkles aria-hidden="true" className="h-3 w-3 text-primary" />
          <span className="ai-gradient-text">Written by AI</span>
        </span>
      )}
    </div>
  );
}

function GitHub({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const handle = githubHandle(item.githubUsername);
  if (!handle) return null;
  return (
    <a className="cele-github" href={`https://github.com/${encodeURIComponent(handle)}`} target="_blank" rel="noopener noreferrer" aria-label={`${item.name} on GitHub: @${handle} (opens in a new tab)`}>
      <GitHubMark className="h-4 w-4 shrink-0" />
      <span>@{handle}</span>
    </a>
  );
}

function Facts({ item, extra }: Readonly<{ item: CelebrationPageItem; extra?: ReactNode }>) {
  const milestone = milestoneLabel(item);
  return (
    <div className="cele-facts">
      {milestone && <span className="cele-chip">{milestone}</span>}
      <span className="cele-chip">
        <Heart aria-hidden="true" className="h-3.5 w-3.5" />
        {item.wishCount === 1 ? "1 wish" : `${item.wishCount} wishes`}
      </span>
      {extra}
    </div>
  );
}

function Hero({ item, today, onOpen, paused, extra }: Readonly<CardProps & { paused: boolean; extra?: ReactNode }>) {
  const reduced = usePrefersReducedMotion();
  const stage = useRef<HTMLDivElement>(null);
  const { run, cheer } = useCheer(stage, paused, item.wishCount);
  const Icon = item.kind === "BIRTHDAY" ? Cake : Trophy;
  return (
    <article className="cele-card" data-kind={item.kind} style={hueOf(item)} aria-label={`${nameOf(item)}, ${plainOccasion(item, today)}`}>
      <div ref={stage}>
        <Stage item={item} onCheer={cheer} />
      </div>
      <div className="cele-body">
        <p className="cele-when">
          <Icon aria-hidden="true" />
          {plainOccasion(item, today)}
        </p>
        <h3>
          <button type="button" className="cele-open" aria-haspopup="dialog" onClick={() => onOpen(item)}>
            {nameOf(item)}
          </button>
        </h3>
        {item.designation && <p className="cele-job">{item.designation}</p>}
        {item.department && <p className="cele-team">{item.department}</p>}
        <GitHub item={item} />
        <Facts item={item} extra={extra} />
        <Note item={item} />
        <Button className="cele-action" aria-haspopup="dialog" onClick={() => onOpen(item)}>
          {actionWords(item)}
        </Button>
      </div>
      {run > 0 && !reduced && <CeleBurst key={run} kind={item.kind} originY={MEDAL_Y} />}
    </article>
  );
}

/** Today's cards: one stands alone; several are swiped, or stepped through with the two buttons. */
function TodayRow({ items, render }: Readonly<{ items: CelebrationPageItem[]; render: (i: CelebrationPageItem) => ReactNode }>) {
  const row = useRef<HTMLUListElement>(null);
  const reduced = usePrefersReducedMotion();
  const [at, setAt] = useState(0);
  if (items.length === 1) return <>{render(items[0])}</>;
  const stepOf = (el: HTMLUListElement) => (el.children[1] as HTMLElement).offsetLeft - (el.children[0] as HTMLElement).offsetLeft;
  const onScroll = () => {
    const el = row.current;
    if (el) setAt(slideAt(el.scrollLeft, stepOf(el), el.scrollWidth - el.clientWidth, items.length));
  };
  const go = (to: number) => {
    const el = row.current;
    if (el) el.scrollTo({ left: to * stepOf(el), behavior: reduced ? "auto" : "smooth" });
  };
  return (
    <div className="grid min-w-0 gap-2">
      <ul ref={row} className="cele-row" onScroll={onScroll} aria-label="Today's celebrations">
        {items.map((i) => (
          <li key={keyOf(i)}>{render(i)}</li>
        ))}
      </ul>
      <div className="cele-pager">
        <Button variant="outline" size="icon" aria-label="Previous person" disabled={at === 0} onClick={() => go(at - 1)}>
          <ChevronLeft aria-hidden="true" className="h-5 w-5" />
        </Button>
        <p aria-live="polite">
          {at + 1} of {items.length}
        </p>
        <Button variant="outline" size="icon" aria-label="Next person" disabled={at === items.length - 1} onClick={() => go(at + 1)}>
          <ChevronRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </div>
  );
}

function SmallCard({ item, today, onOpen }: Readonly<CardProps>) {
  const party = item.kind === "BIRTHDAY";
  return (
    <li className="cele-small" data-kind={item.kind} style={hueOf(item)}>
      <div className="cele-side" aria-hidden="true">
        {party && <Bunting />}
        <Photo item={item} />
        <span className="cele-seal">{party ? <Cake /> : <Years item={item} />}</span>
      </div>
      <div className="cele-info">
        <h3>
          <button type="button" className="cele-open" aria-haspopup="dialog" onClick={() => onOpen(item)}>
            {nameOf(item)}
          </button>
        </h3>
        {jobOf(item) && <p className="cele-team">{jobOf(item)}</p>}
        <p className="cele-when">{plainOccasion(item, today)}</p>
        <p className="cele-team">
          {weekdayLabel(item.date)} · {inDaysLabel(item.date, today)}
        </p>
      </div>
      <ChevronRight aria-hidden="true" className="cele-go" />
    </li>
  );
}

function Upcoming({ title, items, today, onOpen }: Readonly<{ title: string; items: CelebrationPageItem[]; today: string; onOpen: CardProps["onOpen"] }>) {
  if (items.length === 0) return null;
  return (
    <PhoneSection title={title} className="!mt-0">
      <ul className="cele-list" aria-label={title}>
        {items.map((i) => (
          <SmallCard key={keyOf(i)} item={i} today={today} onOpen={onOpen} />
        ))}
      </ul>
    </PhoneSection>
  );
}

function nobodyWords(items: CelebrationPageItem[], today: string): string {
  if (items.length === 0) return "Nothing in the next 30 days.";
  const next = nextUp(items, today);
  return next ? `Nobody today. The next one is ${inDaysLabel(next.date, today)}.` : "Nobody today.";
}

export function PhoneCelebrations({
  items,
  today,
  onOpen,
  paused = false,
  extra
}: Readonly<{ items: CelebrationPageItem[]; today: string; onOpen: CardProps["onOpen"]; paused?: boolean; extra?: (i: CelebrationPageItem) => ReactNode }>) {
  const todays = items.filter((i) => i.section === "TODAY");
  return (
    <div className="grid min-w-0 gap-4">
      <GoodNews kind="anniversary" items={todays.filter((i) => i.isMe && i.kind === "ANNIVERSARY").map((i) => ({ id: i.date, done: true }))} />
      <PhoneSection title="Today" className="!mt-0">
        {todays.length === 0 ? (
          <p className="phone-card text-sm text-muted-foreground">{nobodyWords(items, today)}</p>
        ) : (
          <TodayRow items={todays} render={(i) => <Hero item={i} today={today} onOpen={onOpen} paused={paused} extra={extra?.(i)} />} />
        )}
      </PhoneSection>
      <Upcoming title="This week" items={items.filter((i) => i.section === "THIS_WEEK")} today={today} onOpen={onOpen} />
      <Upcoming title="Coming up" items={items.filter((i) => i.section === "COMING_UP")} today={today} onOpen={onOpen} />
    </div>
  );
}
