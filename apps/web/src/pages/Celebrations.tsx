/**
 * V28 Celebrations page (/app/celebrations): today's hero, this week's cards, the next 30 days by
 * week, and a wishes wall per occasion — as cards, as one table or as a month calendar (the same
 * remembered view toggle Attendance → Team uses; the calendar is GET /attendance/celebrations/month). Data: GET /attendance/celebrations?range=upcoming
 * (apps/api/src/services/celebrations-page.service.ts) — the same people the strip shows, with one
 * stored note per occasion and wish counts. Pure rules: lib/celebrations.ts.
 *
 * Cards: components/ProfileCard.tsx (photo or initials, name, job title, GitHub for a viewer who
 * may see it, the occasion badge). One accent per card drives its ring, glow and spotlight: rose
 * for birthdays, brand for anniversaries, gold for milestone anniversaries (five years, ten or
 * more). The grids auto-fill: one column on a phone, then as many as fit.
 *
 * AI: a note the model wrote (message.source === "AI") carries the app's AI label — the sparkle
 * and the AI gradient text, as on Tickets' "AI summary". A template note carries nothing.
 *
 * RECEIVING WISHES. The celebrant's in-app notification links here with ?occasion=<kind>-<day>
 * (notifyCelebrant in the service). That card is scrolled to and ringed, a this-week card opens on
 * its wishes, and a past occasion (no longer on the page) gets its own wishes panel at the top. The
 * celebrant's own cards show how many wishes are new since they last looked (kept in this browser),
 * and the wall marks those wishes "New", newest first, each with the author's photo, name and time.
 *
 * Motion (all of it off under prefers-reduced-motion — the CSS rules only exist inside a
 * no-preference block, the counters jump, and confetti is not mounted at all): staggered card
 * entrance, hover lift, one burst of confetti through lib/render-loop.ts, the pointer tilt,
 * spotlight and border glow (ProfileCard), the card flip, and the rolling wish count.
 *
 * Day and month only, never a year or an age.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Cake,
  CalendarClock,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Heart,
  Loader2,
  MessageCircleHeart,
  PartyPopper,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Trash2,
  Trophy
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { ProfileCard, ProfileCardBadge, ProfileCardChip, profileInitials } from "../components/ProfileCard";
import { CelebrationConfetti } from "../components/attendance/CelebrationConfetti";
import {
  CELEBRATIONS_PAGE_KEY,
  CELEBRATIONS_WEEK_KEY,
  celebrationsMonthKey,
  celebrationWishesKey,
  celebrationsApi,
  type CelebrationPageItem,
  type CelebrationWish,
  type CelebrationsPage as PageData,
  type OccasionRef
} from "../components/attendance/Celebrations";
import { Segmented } from "../components/attendance/attendance-ui";
import { PageHeader } from "../components/PageHeader";
import { PhoneCelebrations } from "../components/phone/self/PhoneCelebrations";
import { usePhoneFrame } from "../lib/phone-look";
import { QueryState } from "../components/QueryState";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { EmptyState } from "../components/ui/empty-state";
import { Skeleton } from "../components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Popover, PopoverAnchor, PopoverContent } from "../components/ui/popover";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import {
  celebrationAccent,
  filterByTab,
  groupByWeek,
  heroLine,
  inDaysLabel,
  isNewWish,
  milestoneLabel,
  newestFirst,
  nextUp,
  NOTHING_SEEN,
  occasionBadge,
  parseOccasionParam,
  unseenCount,
  weekdayLabel,
  WISH_MAX,
  wishLength,
  wishTimeLabel,
  type CelebrationTab,
  type WishesSeen
} from "../lib/celebrations";
import { monthLabel, monthOf, shiftMonth, WEEKDAY_HEADERS } from "../lib/attendance-calendar";
import {
  buildAgenda,
  buildCelebrationMonth,
  dayCounts,
  filterPeople,
  firstName,
  groupDay,
  monthInWindow,
  moveDay,
  SEARCH_THRESHOLD,
  splitStack,
  stepMonth,
  type CelebrationDay
} from "../lib/celebration-calendar";
import { runInBackground } from "../lib/run-in-background";
import { useCountUp, usePrefersReducedMotion } from "../lib/use-motion";
import { useRememberedView, type CardsTableOrCalendar } from "../lib/use-remembered-view";
import { cn } from "../lib/utils";
import { fileUrl } from "../services/api";
import { useAuthStore } from "../store/auth";

const errorMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
const VIEWS: readonly CardsTableOrCalendar[] = ["cards", "table", "calendar"];
const refOf = (item: CelebrationPageItem): OccasionRef => ({ userId: item.userId, kind: item.kind, date: item.date });
const keyOf = (item: Pick<CelebrationPageItem, "userId" | "kind" | "date">) => `${item.userId}-${item.kind}-${item.date}`;

/** Polls while a note is being written, for about two minutes at most. */
const POLL_MS = 4000;
const MAX_POLLS = 30;

/** The occasion the notification linked to: always the viewer's own (the link has no user id). */
interface FocusTarget {
  key: string;
  ref: OccasionRef;
}

export function CelebrationsPage() {
  const reduced = usePrefersReducedMotion();
  const phone = usePhoneFrame();
  const role = useAuthStore((s) => s.user?.role);
  const viewerId = useAuthStore((s) => s.user?.id);
  const [tab, setTab] = useState<CelebrationTab>("ALL");
  const [storedView, setView] = useRememberedView<CardsTableOrCalendar>(`celebrations.view.${viewerId ?? "anon"}`, "cards", VIEWS);
  const [calendarMonth, setCalendarMonth] = useState<string | null>(null);
  const [params] = useSearchParams();
  const linked = parseOccasionParam(params.get("occasion"));
  const focus: FocusTarget | null = linked && viewerId ? { key: keyOf({ userId: viewerId, ...linked }), ref: { userId: viewerId, ...linked } } : null;
  // A notification lands on the cards (where the wishes open) until the reader picks a view.
  const [linkOverride, setLinkOverride] = useState(Boolean(focus));
  const view = linkOverride ? "cards" : storedView;
  // Whose sheet is open on a phone. A notification opens on the person it is about, once: up here, a change of tab or view does not open it again.
  const [openKey, setOpenKey] = useState<string | null>(focus?.key ?? null);
  useEffect(() => {
    if (focus?.key) setOpenKey(focus.key);
  }, [focus?.key]);
  const query = useQuery({
    queryKey: CELEBRATIONS_PAGE_KEY,
    queryFn: celebrationsApi.page,
    staleTime: 60_000,
    retry: false,
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.messagePending) && q.state.dataUpdateCount < MAX_POLLS ? POLL_MS : false)
  });

  return (
    <div className="grid min-w-0 gap-6">
      <PageHeader title="Celebrations" description="Birthdays and work anniversaries across the workspace. Day and month only, never a year or an age." icon={PartyPopper} />
      <QueryState query={query} what="celebrations" loading={<PageSkeleton />}>
        {(data) =>
          data.enabled ? (
            <Tabs value={tab} onValueChange={(v) => setTab(v as CelebrationTab)} className="grid min-w-0 gap-6">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <TabsList className="w-fit max-w-full flex-wrap">
                  <TabsTrigger value="ALL" className={phone ? "min-w-[44px]" : undefined}>All</TabsTrigger>
                  <TabsTrigger value="BIRTHDAY">Birthdays</TabsTrigger>
                  <TabsTrigger value="ANNIVERSARY">Work anniversaries</TabsTrigger>
                </TabsList>
                <Segmented
                  label="View"
                  value={view}
                  onChange={(v) => {
                    setLinkOverride(false);
                    setView(v);
                  }}
                  className="ml-auto"
                  options={[
                    { value: "cards", label: "Cards" },
                    { value: "table", label: "Table" },
                    { value: "calendar", label: "Calendar" }
                  ]}
                />
              </div>
              {focus && !data.items.some((i) => keyOf(i) === focus.key) && <PastOccasionWishes target={focus.ref} />}
              {(["ALL", "BIRTHDAY", "ANNIVERSARY"] as const).map((t) => (
                <TabsContent key={t} value={t} className="mt-0 min-w-0">
                  {view === "calendar" && <CelebrationsCalendar today={data.today ?? ""} month={calendarMonth ?? monthOf(data.today ?? "")} onMonth={setCalendarMonth} tab={t} />}
                  {view === "table" && <CelebrationsTable data={data} tab={t} />}
                  {view === "cards" && phone && <PhoneSections data={data} tab={t} openKey={openKey} onOpenKey={setOpenKey} />}
                  {view === "cards" && !phone && <Sections data={data} tab={t} reduced={reduced} focusKey={focus?.key} />}
                </TabsContent>
              ))}
            </Tabs>
          ) : (
            <EmptyState
              icon={PartyPopper}
              title="Celebrations are switched off"
              description={
                role === "SUPER_ADMIN"
                  ? "Switch them on under Workspace settings → People (HR) → Welcome moments on Home."
                  : "Your workspace has not switched on birthdays and work anniversaries."
              }
            />
          )
        }
      </QueryState>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="grid gap-4">
      <Skeleton className="h-48 w-full rounded-2xl" />
      <div className="celebration-grid">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    </div>
  );
}

/** Staggered entrance: 70ms apart, capped so a long list never waits on its last card. */
const staggerStyle = (i: number, step = 70) => ({ "--stagger-delay": `${Math.min(i, 8) * step}ms` }) as CSSProperties;

function SectionHeading({ id, icon: Icon, title, count, hint }: Readonly<{ id: string; icon: typeof Cake; title: string; count: number; hint?: string }>) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id={id} className="flex items-center gap-2 text-lg font-semibold">
        <Icon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        {title}
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{count}</span>
      </h2>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Sections({ data, tab, reduced, focusKey }: Readonly<{ data: PageData; tab: CelebrationTab; reduced: boolean; focusKey?: string }>) {
  const items = filterByTab(data.items, tab);
  const today = data.today ?? "";
  const todays = items.filter((i) => i.section === "TODAY");
  const week = items.filter((i) => i.section === "THIS_WEEK");
  const later = items.filter((i) => i.section === "COMING_UP");
  const upNext = todays.length === 0 ? nextUp(items, today) : undefined;

  if (items.length === 0) {
    return <EmptyState icon={CalendarClock} title="Nothing in the next 30 days" description="When someone you can see has a birthday or work anniversary coming up, it shows here." />;
  }

  return (
    <div className="grid min-w-0 gap-10">
      {todays.length > 0 && (
        <section aria-labelledby="celebrations-today" className="grid min-w-0 gap-3">
          <SectionHeading id="celebrations-today" icon={PartyPopper} title="Today" count={todays.length} />
          <div className={cn("grid min-w-0 gap-4", todays.length > 1 && "2xl:grid-cols-2")}>
            {todays.map((item, i) => (
              <FocusFrame key={keyOf(item)} focused={keyOf(item) === focusKey} className="celebration-rise min-w-0" style={staggerStyle(i)}>
                <Hero item={item} today={today} confetti={!reduced && i === 0} />
              </FocusFrame>
            ))}
          </div>
        </section>
      )}
      {upNext && <NextUpCard item={upNext} today={today} />}

      {week.length > 0 && (
        <section aria-labelledby="celebrations-week" className="grid min-w-0 gap-3">
          <SectionHeading id="celebrations-week" icon={CalendarDays} title="This week" count={week.length} hint="Turn a card over for the note and the wishes." />
          <ul className="celebration-grid min-w-0">
            {week.map((item, i) => (
              <FocusFrame as="li" key={keyOf(item)} focused={keyOf(item) === focusKey} className="celebration-rise min-w-0" style={staggerStyle(i)}>
                <FlipCard item={item} today={today} startFlipped={keyOf(item) === focusKey} />
              </FocusFrame>
            ))}
          </ul>
        </section>
      )}

      {later.length > 0 && (
        <section aria-labelledby="celebrations-later" className="grid min-w-0 gap-4">
          <SectionHeading id="celebrations-later" icon={CalendarClock} title="Coming up" count={later.length} hint="The next 30 days, by week." />
          {groupByWeek(later).map((group) => (
            <div key={group.weekStart} className="grid min-w-0 gap-2">
              <h3 className="text-sm font-medium text-muted-foreground">{group.label}</h3>
              <ul className="celebration-grid-compact min-w-0">
                {group.items.map((item, i) => (
                  <li key={keyOf(item)} className="celebration-rise min-w-0" style={staggerStyle(i, 45)}>
                    <ComingUpRow item={item} today={today} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function PhoneSections({ data, tab, openKey, onOpenKey }: Readonly<{ data: PageData; tab: CelebrationTab; openKey: string | null; onOpenKey: (key: string | null) => void }>) {
  const items = filterByTab(data.items, tab);
  const open = items.find((i) => keyOf(i) === openKey) ?? null;
  return (
    <>
      <PhoneCelebrations items={items} today={data.today ?? ""} onOpen={(i) => onOpenKey(keyOf(i))} paused={open !== null} extra={(i) => <NewWishesPill item={i} />} />
      <OccasionDialog item={open} today={data.today ?? ""} wishes={open?.section !== "COMING_UP"} onClose={() => onOpenKey(null)} />
    </>
  );
}

/** The card a notification linked to: scrolled into view once, and ringed in its accent. */
function FocusFrame({ focused, as: Tag = "div", className, style, children }: Readonly<{ focused: boolean; as?: "div" | "li"; className?: string; style?: CSSProperties; children: ReactNode }>) {
  const ref = useRef<HTMLDivElement & HTMLLIElement>(null);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    // Once, when the page opens on it; not again on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused]);
  return (
    <Tag ref={ref} className={cn(className, focused && "celebration-focus")} style={style} data-focused={focused || undefined}>
      {children}
    </Tag>
  );
}

/* ------------------------------------------------------------------ *
 * Pieces
 * ------------------------------------------------------------------ */

const displayName = (item: Pick<CelebrationPageItem, "isMe" | "name">) => (item.isMe ? "You" : item.name);

function PersonAvatar({ item, className, fallbackClassName }: Readonly<{ item: Pick<CelebrationPageItem, "name" | "avatarUrl">; className?: string; fallbackClassName?: string }>) {
  const src = fileUrl(item.avatarUrl);
  return (
    <Avatar className={className}>
      {src && <AvatarImage src={src} alt="" className="object-cover" />}
      <AvatarFallback className={cn("bg-muted font-semibold text-foreground", fallbackClassName)}>{profileInitials(item.name)}</AvatarFallback>
    </Avatar>
  );
}

/** "Birthday" or "5-year work anniversary", with the occasion's icon in the card's accent. */
function OccasionBadge({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const Icon = item.kind === "BIRTHDAY" ? Cake : Trophy;
  return <ProfileCardBadge icon={<Icon className="h-3.5 w-3.5" aria-hidden="true" />}>{occasionBadge(item)}</ProfileCardBadge>;
}

function MilestoneChip({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const label = milestoneLabel(item);
  if (!label) return null;
  return (
    <ProfileCardChip>
      <Star className="profile-card-accent h-3 w-3" aria-hidden="true" />
      {label}
    </ProfileCardChip>
  );
}

/** The app's AI marking (sparkle + AI gradient text), for a note the model wrote. */
function AiLabel() {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
      <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
      <span className="ai-gradient-text">Written by AI</span>
    </span>
  );
}

/** The occasion's note: the short or the long one, with the AI label only when the model wrote it. */
function Note({ item, long = false, className }: Readonly<{ item: CelebrationPageItem; long?: boolean; className?: string }>) {
  if (!item.message) return item.messagePending ? <NotePending className={className} /> : null;
  return (
    <div className={cn("grid min-w-0 gap-1", className)}>
      <p className={cn("break-words text-sm text-muted-foreground", long ? "leading-relaxed" : "line-clamp-3")}>{long ? item.message.special : item.message.short}</p>
      {item.message.source === "AI" && (
        <div className={cn("flex", !long && "justify-center")}>
          <AiLabel />
        </div>
      )}
    </div>
  );
}

function NotePending({ className }: Readonly<{ className?: string }>) {
  return (
    <p className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)} role="status">
      <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="ai-gradient-text font-medium">Writing a note…</span>
    </p>
  );
}

/** The wish count, rolling to its new value when one arrives. Screen readers get the figure once. */
function WishCount({ count, className }: Readonly<{ count: number; className?: string }>) {
  const reduced = usePrefersReducedMotion();
  const shown = useCountUp(count, reduced);
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <Heart className={cn("h-3.5 w-3.5", count > 0 && "profile-card-accent fill-current")} aria-hidden="true" />
      <span aria-hidden="true" className="tabular-nums">
        {shown} {shown === 1 ? "wish" : "wishes"}
      </span>
      <span className="sr-only">{count === 1 ? "1 wish" : `${count} wishes`}</span>
    </span>
  );
}

/** "3 new" on the celebrant's own card: wishes that arrived since they last looked. */
function NewWishesPill({ item }: Readonly<{ item: CelebrationPageItem }>) {
  const [seen] = useWishesSeen(item.isMe ? refOf(item) : null);
  const n = item.isMe ? unseenCount(item.wishCount, seen) : 0;
  if (n === 0) return null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">
      <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
        <span className="absolute inline-flex h-full w-full rounded-full bg-primary-foreground/70 motion-safe:animate-ping" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-primary-foreground" />
      </span>
      {n} new
    </span>
  );
}

/** The occasion as a ProfileCard: photo, name, job title, GitHub (when the viewer may see it), badge. */
function OccasionCard({
  item,
  today,
  variant = "default",
  showDate = true,
  footer,
  children
}: Readonly<{ item: CelebrationPageItem; today: string; variant?: "default" | "compact"; showDate?: boolean; footer?: ReactNode; children?: ReactNode }>) {
  const when = item.date === today ? "Today" : weekdayLabel(item.date);
  return (
    <ProfileCard
      as="div"
      variant={variant}
      name={displayName(item)}
      avatarUrl={item.avatarUrl}
      designation={item.designation}
      department={item.department}
      githubUsername={item.githubUsername}
      accent={celebrationAccent(item)}
      topLeft={variant === "compact" ? undefined : milestoneLabel(item) && <MilestoneChip item={item} />}
      topRight={variant === "compact" || !showDate ? undefined : <ProfileCardChip>{when}</ProfileCardChip>}
      badges={
        <>
          <OccasionBadge item={item} />
          {variant === "compact" && <MilestoneChip item={item} />}
          <NewWishesPill item={item} />
        </>
      }
      footer={footer}
    >
      {children}
    </ProfileCard>
  );
}

/**
 * Today: the person's card beside the day's note, in one panel. Confetti once, over it. On the
 * viewer's own day the wishes are the point, so they are open from the start and laid out wide.
 */
function Hero({ item, today, confetti }: Readonly<{ item: CelebrationPageItem; today: string; confetti: boolean }>) {
  const [showWishes, setShowWishes] = useState(item.isMe);
  const panelId = useId();
  return (
    <section
      aria-label={backLabel(item)}
      className="celebration-hero profile-card relative min-w-0 overflow-hidden rounded-2xl border bg-card p-4 shadow-sm sm:p-5"
      data-accent={celebrationAccent(item)}
    >
      {confetti && <CelebrationConfetti />}
      <div className="relative grid min-w-0 gap-5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:items-center">
        <OccasionCard item={item} today={today} showDate={false} />
        <div className="grid min-w-0 content-center gap-2">
          <p className="profile-card-accent text-xs font-semibold uppercase tracking-wide">{item.kind === "BIRTHDAY" ? "Birthday" : "Work anniversary"} · today</p>
          <p className="text-xl font-semibold tracking-tight sm:text-2xl">{heroLine(item)}</p>
          <Note item={item} long />
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <Button variant={item.isMe ? "default" : "outline"} size="sm" aria-expanded={showWishes} aria-controls={panelId} onClick={() => setShowWishes((v) => !v)}>
              <MessageCircleHeart className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {wishesButtonLabel(item, showWishes)}
            </Button>
            <WishCount count={item.wishCount} />
          </div>
        </div>
      </div>
      {showWishes && (
        <div id={panelId} className="relative mt-4 border-t pt-4">
          <WishesWall occasion={refOf(item)} name={item.name} isMe={item.isMe} variant={item.isMe ? "wide" : "default"} />
        </div>
      )}
    </section>
  );
}

function wishesButtonLabel(item: CelebrationPageItem, open: boolean): string {
  if (open) return "Hide wishes";
  if (item.isMe) return "Your wishes";
  return item.canWish ? "Send a wish" : "Read the wishes";
}

function NextUpCard({ item, today }: Readonly<{ item: CelebrationPageItem; today: string }>) {
  return (
    <section aria-label="Next up" className="grid min-w-0 gap-2 sm:max-w-md">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Nobody today · next up {inDaysLabel(item.date, today)}
      </p>
      <OccasionCard item={item} today={today} variant="compact" footer={<span className="text-xs text-muted-foreground">{weekdayLabel(item.date)}</span>} />
    </section>
  );
}

/**
 * After React Bits' flip card: the front is the person's card, the back the day's note and the
 * wishes. The turn is a real button on each face (aria-pressed), focus moves to the face that turns
 * up, and Escape on the back turns it back. Only the face showing is reachable (inert). The front's
 * "Send wishes" fades in on hover (ProfileCard's hover reveal); touch and keyboard always see it.
 */
function FlipCard({ item, today, startFlipped = false }: Readonly<{ item: CelebrationPageItem; today: string; startFlipped?: boolean }>) {
  const [flipped, setFlipped] = useState(startFlipped);
  const frontButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const turn = (to: boolean) => {
    setFlipped(to);
    // After the faces swap `inert`, so the target can take focus.
    requestAnimationFrame(() => (to ? backButton : frontButton).current?.focus());
  };
  const when = item.date === today ? "Today" : weekdayLabel(item.date);
  let action = "Read the wishes";
  if (item.isMe) action = "Your wishes";
  else if (item.canWish) action = "Send wishes";
  return (
    <div className="celebration-flip h-full min-w-0">
      <div className="celebration-flip-inner h-full" data-flipped={flipped}>
        {/* Front */}
        <article className="celebration-face min-w-0" aria-hidden={flipped} inert={flipped} aria-label={backLabel(item)}>
          <OccasionCard
            item={item}
            today={today}
            footer={
              <>
                <WishCount count={item.wishCount} className="pl-1" />
                <Button ref={frontButton} variant="ghost" size="sm" className="profile-card-reveal" aria-pressed={false} onClick={() => turn(true)}>
                  {item.canWish ? <Send className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />}
                  {action}
                </Button>
              </>
            }
          >
            <div className="min-h-[3.75rem]">
              <Note item={item} className="text-center" />
            </div>
          </OccasionCard>
        </article>
        {/* Back */}
        <article
          className="celebration-face celebration-back profile-card min-w-0"
          data-accent={celebrationAccent(item)}
          aria-hidden={!flipped}
          inert={!flipped}
          aria-label={`${backLabel(item)}: note and wishes`}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.defaultPrevented) {
              e.stopPropagation();
              turn(false);
            }
          }}
        >
          <div className="profile-card-frame">
            <div className="profile-card-tile flex flex-col gap-3 p-4">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <PersonAvatar item={item} className="profile-card-avatar h-8 w-8" fallbackClassName="text-[11px]" />
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold">{displayName(item)}</h3>
                    <p className="truncate text-xs text-muted-foreground">
                      {occasionBadge(item)} · {when}
                    </p>
                  </div>
                </div>
                <Button ref={backButton} variant="ghost" size="sm" aria-pressed={true} onClick={() => turn(false)}>
                  <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Back
                </Button>
              </div>
              <Note item={item} long />
              {flipped && <WishesWall occasion={refOf(item)} name={item.name} isMe={item.isMe} variant="compact" />}
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}

function backLabel(item: CelebrationPageItem): string {
  const whose = item.isMe ? "Your" : item.name + "'s";
  return `${whose} ${item.kind === "BIRTHDAY" ? "birthday" : "work anniversary"}`;
}

function ComingUpRow({ item, today }: Readonly<{ item: CelebrationPageItem; today: string }>) {
  return (
    <OccasionCard
      item={item}
      today={today}
      variant="compact"
      footer={
        <span className="truncate text-xs text-muted-foreground">
          {weekdayLabel(item.date)} · {inDaysLabel(item.date, today)}
        </span>
      }
    />
  );
}

/* ------------------------------------------------------------------ *
 * The table view
 * ------------------------------------------------------------------ */

/** Every occasion in one table, in the same groups as the cards; a row's action opens its note and
 *  wishes in a dialog. Narrow screens scroll it sideways. */
function CelebrationsTable({ data, tab }: Readonly<{ data: PageData; tab: CelebrationTab }>) {
  const items = filterByTab(data.items, tab);
  const today = data.today ?? "";
  const [open, setOpen] = useState<CelebrationPageItem | null>(null);
  const groups: Array<{ label: string; items: CelebrationPageItem[] }> = [];
  const todays = items.filter((i) => i.section === "TODAY");
  const week = items.filter((i) => i.section === "THIS_WEEK");
  if (todays.length) groups.push({ label: "Today", items: todays });
  if (week.length) groups.push({ label: "This week", items: week });
  for (const g of groupByWeek(items.filter((i) => i.section === "COMING_UP"))) groups.push({ label: `Coming up · ${g.label}`, items: g.items });

  if (items.length === 0) {
    return <EmptyState icon={CalendarClock} title="Nothing in the next 30 days" description="When someone you can see has a birthday or work anniversary coming up, it shows here." />;
  }

  return (
    <>
      <div className="min-w-0 overflow-x-auto rounded-xl border bg-card">
        <Table className="min-w-[54rem]">
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Job title</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Occasion</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>When</TableHead>
              <TableHead className="text-right">Wishes</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          {groups.map((g) => (
            <TableBody key={g.label}>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={8} className="py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {g.label}
                </TableCell>
              </TableRow>
              {g.items.map((item) => (
                <TableRow key={keyOf(item)}>
                  <TableCell>
                    <div className="flex min-w-0 items-center gap-2">
                      <PersonAvatar item={item} className="h-8 w-8" fallbackClassName="text-[11px]" />
                      <span className="truncate font-medium">{displayName(item)}</span>
                      <NewWishesPill item={item} />
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{item.designation ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{item.department ?? "—"}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      {item.kind === "BIRTHDAY" ? <Cake className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" aria-hidden="true" /> : <Trophy className="h-3.5 w-3.5 text-primary" aria-hidden="true" />}
                      {occasionBadge(item)}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{weekdayLabel(item.date)}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{inDaysLabel(item.date, today)}</TableCell>
                  <TableCell className="text-right tabular-nums">{item.section === "COMING_UP" ? "—" : item.wishCount}</TableCell>
                  <TableCell className="text-right">
                    {item.section !== "COMING_UP" && (
                      <Button variant={item.canWish ? "outline" : "ghost"} size="sm" onClick={() => setOpen(item)}>
                        {item.canWish ? "Send a wish" : "Wishes"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      </div>
      <OccasionDialog item={open} today={today} wishes onClose={() => setOpen(null)} />
    </>
  );
}

/** An occasion's note and wishes in a dialog (the table's action, the calendar's click). Occasions
 *  outside the wishing window show the person's card and details only. */
function OccasionDialog({ item, today, wishes, onClose }: Readonly<{ item: CelebrationPageItem | null; today: string; wishes: boolean; onClose: () => void }>) {
  return (
    <Dialog open={Boolean(item)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[min(95vw,36rem)] max-w-none">
        {item && (
          <>
            <DialogHeader>
              <DialogTitle>{backLabel(item)}</DialogTitle>
              <DialogDescription>
                {occasionBadge(item)} · {weekdayLabel(item.date)}
              </DialogDescription>
            </DialogHeader>
            {wishes ? (
              <>
                <Note item={item} long />
                <WishesWall occasion={refOf(item)} name={item.name} isMe={item.isMe} />
              </>
            ) : (
              <div className="grid min-w-0 gap-3">
                <div className="max-w-xs">
                  <OccasionCard item={item} today={today} />
                </div>
                <Note item={item} long />
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm" disabled>
                    <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Send wishes
                  </Button>
                  <p className="text-sm text-muted-foreground">Wishes open during the week of the occasion.</p>
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * The calendar view
 * ------------------------------------------------------------------ */

/** The chip's words for a screen reader: "Asha, birthday" or "Ben, 5-year work anniversary". */
const chipLabel = (item: CelebrationPageItem) => `${displayName(item)}, ${occasionBadge(item).toLowerCase()}`;

/** One person in a day: the event icon, a small avatar and the first name, tinted in the card's accent. */
function PersonChip({ item, onOpen, focusable = false, className }: Readonly<{ item: CelebrationPageItem; onOpen: (i: CelebrationPageItem) => void; focusable?: boolean; className?: string }>) {
  const Icon = item.kind === "BIRTHDAY" ? Cake : Trophy;
  return (
    <button
      type="button"
      tabIndex={focusable ? 0 : -1}
      data-accent={celebrationAccent(item)}
      aria-label={chipLabel(item)}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(item);
      }}
      className={cn("celebration-chip focus-ring flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left text-xs font-medium motion-safe:transition-colors", className)}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <PersonAvatar item={item} className="h-4 w-4 shrink-0" fallbackClassName="text-[8px]" />
      <span className="truncate">{item.isMe ? "You" : firstName(item.name)}</span>
    </button>
  );
}

/** Cards · Table · Calendar's third view: a month grid (Monday first), an agenda on phones. */
function CelebrationsCalendar({ today, month, onMonth, tab }: Readonly<{ today: string; month: string; onMonth: (m: string) => void; tab: CelebrationTab }>) {
  const query = useQuery({
    queryKey: celebrationsMonthKey(month),
    queryFn: () => celebrationsApi.month(month),
    staleTime: 60_000,
    retry: false,
    placeholderData: (previous) => previous
  });
  const [open, setOpen] = useState<CelebrationPageItem | null>(null);
  const thisMonth = monthOf(today);
  const label = monthLabel(month);
  const step = (delta: number) => onMonth(stepMonth(month, delta, today));

  return (
    <section aria-label="Celebrations calendar" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold" aria-live="polite">
          {label}
        </h2>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="Previous month" disabled={!monthInWindow(shiftMonth(month, -1), today)} onClick={() => step(-1)}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="outline" size="sm" disabled={month === thisMonth} onClick={() => onMonth(thisMonth)}>
            Today
          </Button>
          <Button variant="outline" size="icon" aria-label="Next month" disabled={!monthInWindow(shiftMonth(month, 1), today)} onClick={() => step(1)}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <QueryState query={query} what="the calendar" loading={<Skeleton className="h-96 w-full rounded-xl" />}>
        {(data) => {
          const items = filterByTab(data.items, tab);
          const weekFrom = data.weekFrom ?? today;
          const weekTo = data.weekTo ?? today;
          return (
            <>
              <MonthGrid month={month} today={today} items={items} onOpen={setOpen} />
              <MonthAgenda month={month} today={today} items={items} onOpen={setOpen} />
              <OccasionDialog item={open} today={today} wishes={Boolean(open && open.date >= weekFrom && open.date <= weekTo)} onClose={() => setOpen(null)} />
            </>
          );
        }}
      </QueryState>
    </section>
  );
}

function dayLabel(day: CelebrationDay<CelebrationPageItem>) {
  const who = day.items.map(chipLabel).join("; ");
  return who ? `${weekdayLabel(day.date)}: ${who}` : weekdayLabel(day.date);
}

const EVENT_ICON = { BIRTHDAY: Cake, ANNIVERSARY: Trophy } as const;

/** Two or more people on a day: overlapping photos, each with a small event badge and an accent ring,
 *  then a "+N" bubble. Never wider than STACK_SLOTS, so a day of twenty is as small as a day of two.
 *  A mouse click on a photo opens the person; touch opens the list (it has no hover). */
function DayStack({
  date,
  items,
  onPerson,
  onList,
  pointer,
  hover
}: Readonly<{
  date: string;
  items: CelebrationPageItem[];
  onPerson: (i: CelebrationPageItem) => void;
  onList: () => void;
  pointer: { current: string };
  hover: { onPointerEnter: (e: React.PointerEvent) => void; onPointerLeave: (e: React.PointerEvent) => void };
}>) {
  const { shown, hidden } = splitStack(items);
  return (
    <div
      className="flex min-w-0 items-center pb-1 pl-0.5 pt-0.5"
      onPointerDown={(e) => {
        pointer.current = e.pointerType;
      }}
      onPointerEnter={hover.onPointerEnter}
      onPointerLeave={hover.onPointerLeave}
    >
      {shown.map((item, i) => {
        const Icon = EVENT_ICON[item.kind];
        return (
          <button
            key={keyOf(item)}
            type="button"
            tabIndex={-1}
            data-accent={celebrationAccent(item)}
            aria-label={chipLabel(item)}
            style={{ zIndex: items.length - i }}
            onClick={(e) => {
              e.stopPropagation();
              if (pointer.current === "mouse") onPerson(item);
              else onList();
            }}
            className="celebration-pip focus-ring relative -ml-2 shrink-0 rounded-full first:ml-0"
          >
            <PersonAvatar item={item} className="h-6 w-6" fallbackClassName="text-[9px]" />
            <span className="celebration-pip-badge absolute -bottom-1 -right-1 flex h-3 w-3 items-center justify-center rounded-full">
              <Icon className="h-2 w-2" aria-hidden="true" />
            </span>
          </button>
        );
      })}
      {hidden.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${hidden.length} more on ${weekdayLabel(date)}, show everyone`}
          style={{ zIndex: 0 }}
          onClick={(e) => {
            e.stopPropagation();
            onList();
          }}
          className="celebration-pip focus-ring relative -ml-2 flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-semibold tabular-nums text-foreground"
        >
          +{hidden.length}
        </button>
      )}
    </div>
  );
}

/** One person in the day's list: photo, full name, job title and the event, as a button that opens them. */
function DayListRow({ item, onPick }: Readonly<{ item: CelebrationPageItem; onPick: (i: CelebrationPageItem) => void }>) {
  const Icon = EVENT_ICON[item.kind];
  return (
    <li>
      <button type="button" onClick={() => onPick(item)} className="focus-ring flex w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left hover:bg-muted">
        <PersonAvatar item={item} className="h-8 w-8 shrink-0" fallbackClassName="text-[11px]" />
        <span className="grid min-w-0 flex-1">
          <span className="min-w-0 truncate text-sm font-medium" title={displayName(item)}>
            {displayName(item)}
          </span>
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={item.designation ?? undefined}>
            {item.designation ?? "No job title"}
          </span>
        </span>
        <span data-accent={celebrationAccent(item)} className="celebration-chip inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
          <Icon className="h-3 w-3" aria-hidden="true" />
          {occasionBadge(item)}
        </span>
      </button>
    </li>
  );
}

/** Everyone on a day: the date and counts, Birthdays then Work anniversaries, scrolling, with a search when long. */
function DayList({ date, items, onPick }: Readonly<{ date: string; items: CelebrationPageItem[]; onPick: (i: CelebrationPageItem) => void }>) {
  const [query, setQuery] = useState("");
  const matches = filterPeople(items, query);
  const { birthdays, anniversaries } = groupDay(matches);
  const groups = [
    { label: "Birthdays", people: birthdays },
    { label: "Work anniversaries", people: anniversaries }
  ].filter((g) => g.people.length > 0);
  return (
    <>
      <p className="px-1 text-sm font-semibold">
        {weekdayLabel(date)} <span className="font-normal text-muted-foreground">· {dayCounts(items)}</span>
      </p>
      {items.length > SEARCH_THRESHOLD && <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or job title" aria-label="Search this day" className="h-8" />}
      <div className="grid max-h-72 min-w-0 gap-2 overflow-y-auto pr-0.5">
        {groups.map((g) => (
          <section key={g.label} aria-label={g.label} className="grid gap-0.5">
            <h4 className="px-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {g.label} ({g.people.length})
            </h4>
            <ul className="grid gap-0.5">
              {g.people.map((item) => (
                <DayListRow key={keyOf(item)} item={item} onPick={onPick} />
              ))}
            </ul>
          </section>
        ))}
        {groups.length === 0 && <p className="px-1.5 py-2 text-sm text-muted-foreground">No one matches.</p>}
      </div>
    </>
  );
}

const HOVER_OPEN_MS = 180;
const HOVER_CLOSE_MS = 250;

/** One day of the grid. The list opens on a mouse hover (after a short delay, and it stays while the
 *  pointer is on the stack or the list), on click, and on Enter or Space; touch is click only. */
function DayCell({
  day,
  month,
  focusDay,
  onFocusDay,
  gridRef,
  onOpen
}: Readonly<{
  day: CelebrationDay<CelebrationPageItem>;
  month: string;
  focusDay: string;
  onFocusDay: (date: string) => void;
  gridRef: React.RefObject<HTMLDivElement | null>;
  onOpen: (i: CelebrationPageItem) => void;
}>) {
  const [listOpen, setListOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const byHover = useRef(false);
  const pointer = useRef("mouse");
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const later = (to: boolean, ms: number) => {
    cancel();
    timer.current = window.setTimeout(() => {
      byHover.current = to;
      setListOpen(to);
    }, ms);
  };
  const openList = () => {
    cancel();
    byHover.current = false;
    setListOpen(true);
  };
  const hover = {
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (listOpen) cancel();
      else later(true, HOVER_OPEN_MS);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (listOpen) later(false, HOVER_CLOSE_MS);
      else cancel();
    }
  };
  const pick = (item: CelebrationPageItem) => {
    cancel();
    setListOpen(false);
    onOpen(item);
  };
  const focusCell = (date: string) => {
    onFocusDay(date);
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${date}"]`)?.focus();
  };
  const several = day.items.length > 1;

  return (
    <Popover
      open={listOpen}
      onOpenChange={(o) => {
        cancel();
        setListOpen(o);
      }}
    >
      <PopoverAnchor asChild>
        <div
          role="gridcell"
          data-day={day.date}
          aria-label={dayLabel(day)}
          aria-selected={day.isToday || undefined}
          aria-current={day.isToday ? "date" : undefined}
          aria-haspopup={several ? "dialog" : undefined}
          aria-expanded={several ? listOpen : undefined}
          tabIndex={day.inMonth && focusDay === day.date ? 0 : -1}
          onFocus={() => day.inMonth && onFocusDay(day.date)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              if (e.target !== e.currentTarget || day.items.length === 0) return;
              e.preventDefault();
              if (day.items.length === 1) onOpen(day.items[0]);
              else openList();
              return;
            }
            const next = moveDay(day.date, e.key, month);
            if (next) {
              e.preventDefault();
              focusCell(next);
            }
          }}
          className={cn(
            "focus-ring flex min-h-[6.5rem] min-w-0 flex-col gap-1 border-b border-l p-1.5 first:border-l-0 [&:nth-child(7n+1)]:border-l-0",
            !day.inMonth && "bg-muted/30 text-muted-foreground/60",
            day.isToday && "bg-primary/5"
          )}
        >
          <span
            className={cn(
              "flex h-6 w-6 items-center justify-center self-start rounded-full text-xs tabular-nums",
              day.isToday ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground"
            )}
            aria-hidden="true"
          >
            {day.day}
          </span>
          {day.inMonth && day.items.length === 1 && <PersonChip item={day.items[0]} onOpen={onOpen} />}
          {day.inMonth && several && <DayStack date={day.date} items={day.items} onPerson={pick} onList={openList} pointer={pointer} hover={hover} />}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        // As wide as the longest row needs, between a readable minimum and the viewport (less a margin),
        // so names truncate only when they truly cannot fit.
        className="grid w-max min-w-[18rem] max-w-[min(28rem,calc(100vw-2rem))] gap-2 p-2"
        aria-label={`Everyone on ${weekdayLabel(day.date)}`}
        onPointerEnter={hover.onPointerEnter}
        onPointerLeave={hover.onPointerLeave}
        onOpenAutoFocus={(e) => {
          // Opened by hovering: keep focus where it was; the list is for looking at.
          if (byHover.current) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!byHover.current) gridRef.current?.querySelector<HTMLElement>(`[data-day="${day.date}"]`)?.focus();
        }}
      >
        <DayList date={day.date} items={day.items} onPick={pick} />
      </PopoverContent>
    </Popover>
  );
}

/** From md up: seven columns, Monday first. One tab stop (the focused day); arrows move between days,
 *  Home and End to the week's ends, Enter on a day opens its person (or the list when there are several). */
function MonthGrid({ month, today, items, onOpen }: Readonly<{ month: string; today: string; items: CelebrationPageItem[]; onOpen: (i: CelebrationPageItem) => void }>) {
  const weeks = useMemo(() => buildCelebrationMonth(month, today, items), [month, today, items]);
  const gridRef = useRef<HTMLDivElement>(null);
  const [focusDay, setFocusDay] = useState(() => (monthOf(today) === month ? today : `${month}-01`));
  useEffect(() => {
    setFocusDay(monthOf(today) === month ? today : `${month}-01`);
  }, [month, today]);

  return (
    <div ref={gridRef} role="grid" aria-label={`Birthdays and work anniversaries, ${monthLabel(month)}`} className="hidden min-w-0 overflow-hidden rounded-xl border bg-card md:block">
      <div role="row" className="grid grid-cols-7 border-b bg-muted/40">
        {WEEKDAY_HEADERS.map((h) => (
          <div key={h} role="columnheader" className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
            {h}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0].date} role="row" className="grid grid-cols-7">
          {week.map((day) => (
            <DayCell key={day.date} day={day} month={month} focusDay={focusDay} onFocusDay={setFocusDay} gridRef={gridRef} onOpen={onOpen} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Below md: the month as a list, a date heading with a count and the people under it as rows. */
function MonthAgenda({ month, today, items, onOpen }: Readonly<{ month: string; today: string; items: CelebrationPageItem[]; onOpen: (i: CelebrationPageItem) => void }>) {
  const days = useMemo(() => buildAgenda(month, items), [month, items]);
  if (days.length === 0) {
    return (
      <div className="md:hidden">
        <EmptyState icon={CalendarClock} title={`Nothing in ${monthLabel(month)}`} description="No birthdays or work anniversaries to show this month." />
      </div>
    );
  }
  return (
    <ul className="grid min-w-0 gap-3 md:hidden" aria-label={`Birthdays and work anniversaries, ${monthLabel(month)}`}>
      {days.map((day) => (
        <li key={day.date} className="min-w-0 rounded-xl border bg-card p-3" aria-current={day.date === today ? "date" : undefined}>
          <h3 className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
            {weekdayLabel(day.date)}
            {day.date === today && <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold uppercase text-primary-foreground">Today</span>}
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {day.items.length} {day.items.length === 1 ? "person" : "people"}
            </span>
          </h3>
          <ul className="grid gap-1.5">
            {day.items.map((item) => {
              const Icon = EVENT_ICON[item.kind];
              return (
                <li key={keyOf(item)} className="min-w-0">
                  <button type="button" onClick={() => onOpen(item)} className="focus-ring flex min-h-[44px] w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted">
                    <PersonAvatar item={item} className="h-9 w-9 shrink-0" fallbackClassName="text-[11px]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{displayName(item)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{item.designation ?? "No job title"}</span>
                    </span>
                    <span data-accent={celebrationAccent(item)} className="celebration-chip inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                      <Icon className="h-3 w-3" aria-hidden="true" />
                      {occasionBadge(item)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ *
 * Receiving wishes: what the celebrant has seen
 * ------------------------------------------------------------------ */

const SEEN_EVENT = "celebrations:wishes-seen";
const seenKey = (o: OccasionRef) => `celebrations.wishesSeen.${o.userId}.${o.kind}-${o.date}`;

function readStored(key: string | null): string | null {
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseSeen(raw: string | null): WishesSeen {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<WishesSeen> | null;
    if (v && typeof v.count === "number" && typeof v.at === "string") return { count: v.count, at: v.at };
  } catch {
    /* a damaged entry reads as nothing seen */
  }
  return NOTHING_SEEN;
}

function subscribeSeen(onChange: () => void): () => void {
  window.addEventListener(SEEN_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(SEEN_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** What the celebrant has seen of one occasion's wishes, shared by every card and wall showing it.
 *  null `occasion` (someone else's): always nothing, and nothing is stored. */
function useWishesSeen(occasion: OccasionRef | null): [WishesSeen, (next: WishesSeen) => void] {
  const key = occasion ? seenKey(occasion) : null;
  const raw = useSyncExternalStore(
    subscribeSeen,
    () => readStored(key),
    () => null
  );
  const seen = useMemo(() => parseSeen(raw), [raw]);
  const mark = useCallback(
    (next: WishesSeen) => {
      if (!key) return;
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage blocked: the indicator just stays */
      }
      window.dispatchEvent(new Event(SEEN_EVENT));
    },
    [key]
  );
  return [seen, mark];
}

/** The notification linked to an occasion that is no longer on the page (last week's birthday):
 *  its wishes on their own, so the link never lands on nothing. */
function PastOccasionWishes({ target }: Readonly<{ target: OccasionRef }>) {
  const viewerName = useAuthStore((s) => s.user?.name) ?? "";
  return (
    <section
      aria-label="Your wishes"
      className="celebration-focus profile-card grid min-w-0 gap-3 rounded-2xl border bg-card p-4 shadow-sm sm:p-5"
      data-accent={target.kind === "BIRTHDAY" ? "birthday" : "anniversary"}
    >
      <div className="flex items-center gap-2">
        <MessageCircleHeart className="profile-card-accent h-5 w-5" aria-hidden="true" />
        <h2 className="text-lg font-semibold">
          Wishes for your {target.kind === "BIRTHDAY" ? "birthday" : "work anniversary"} · {weekdayLabel(target.date)}
        </h2>
      </div>
      <WishesWall occasion={target} name={viewerName} isMe variant="wide" />
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * The wishes wall
 * ------------------------------------------------------------------ */

/**
 * Newest first, each with the author's photo, name and when. For the celebrant, wishes newer than
 * the newest they had seen are marked "New" for this visit, and what they have now seen is stored.
 */
function WishesWall({ occasion, name, isMe, variant = "default" }: Readonly<{ occasion: OccasionRef; name: string; isMe: boolean; variant?: "default" | "compact" | "wide" }>) {
  const qc = useQueryClient();
  const fieldId = useId();
  const [text, setText] = useState("");
  const [seen, markSeen] = useWishesSeen(isMe ? occasion : null);
  // What counted as seen when the wall opened: the "New" marks stay put for this visit.
  const [seenAtOpen] = useState<WishesSeen>(seen);
  const wishes = useQuery({ queryKey: celebrationWishesKey(occasion), queryFn: () => celebrationsApi.wishes(occasion), retry: false, staleTime: 30_000 });
  const sorted = useMemo(() => newestFirst(wishes.data?.wishes ?? []), [wishes.data]);
  useEffect(() => {
    if (!isMe || !wishes.data) return;
    const next = { count: sorted.length, at: sorted[0]?.createdAt ?? "" };
    if (next.count !== seen.count || next.at !== seen.at) markSeen(next);
  }, [isMe, wishes.data, sorted, seen, markSeen]);
  const refresh = () => {
    runInBackground(qc.invalidateQueries({ queryKey: celebrationWishesKey(occasion) }));
    runInBackground(qc.invalidateQueries({ queryKey: CELEBRATIONS_PAGE_KEY }));
    runInBackground(qc.invalidateQueries({ queryKey: CELEBRATIONS_WEEK_KEY, exact: true }));
  };
  const post = useMutation({
    mutationFn: () => celebrationsApi.postWish({ ...occasion, body: text.trim() }),
    onSuccess: () => {
      setText("");
      refresh();
      toast.success("Wish sent");
    },
    onError: (err) => toast.error("Could not send your wish", { description: errorMessage(err, "Try again.") })
  });
  const remove = useMutation({
    mutationFn: celebrationsApi.deleteWish,
    onSuccess: () => {
      refresh();
      toast.success("Wish deleted");
    },
    onError: (err) => toast.error("Could not delete the wish", { description: errorMessage(err, "Try again.") })
  });
  const length = wishLength(text);
  const tooLong = length > WISH_MAX;
  const now = new Date();

  return (
    <div className="grid min-w-0 gap-3">
      <h4 className="flex items-center gap-2 text-sm font-semibold">
        <MessageCircleHeart className="profile-card-accent h-4 w-4" aria-hidden="true" />
        {isMe ? "Wishes for you" : "Wishes"}
        {sorted.length > 0 && <span className="font-normal text-muted-foreground">({sorted.length})</span>}
      </h4>
      <QueryState query={wishes} what="the wishes" compact loading={<Skeleton className="h-12 w-full" />}>
        {(data) => (
          <>
            {sorted.length === 0 ? (
              <p className="text-sm text-muted-foreground">{emptyWishesText(isMe, data.canWish)}</p>
            ) : (
              <ul
                className={cn(
                  "grid min-w-0 gap-2 overflow-y-auto pr-1",
                  variant === "compact" && "max-h-56",
                  variant === "default" && "max-h-80",
                  variant === "wide" && "max-h-[28rem] md:grid-cols-2"
                )}
              >
                {sorted.map((w) => (
                  <WishRow key={w.id} wish={w} fresh={isMe && isNewWish(w.createdAt, seenAtOpen)} large={variant === "wide"} now={now} deleting={remove.isPending} onDelete={() => remove.mutate(w.id)} />
                ))}
              </ul>
            )}
            {data.canWish && (
              <form
                className="grid min-w-0 gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (length >= 1 && !tooLong) post.mutate();
                }}
              >
                <label htmlFor={fieldId} className="sr-only">
                  Your wish for {name}
                </label>
                <Textarea id={fieldId} value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={`Write a wish for ${name.split(/\s+/)[0]}…`} className="min-w-0 resize-none" />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("text-xs tabular-nums", tooLong ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
                    {length}/{WISH_MAX}
                  </span>
                  <Button type="submit" size="sm" disabled={post.isPending || length < 1 || tooLong}>
                    {post.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />}
                    Send wish
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}

function WishRow({ wish: w, fresh, large, now, deleting, onDelete }: Readonly<{ wish: CelebrationWish; fresh: boolean; large: boolean; now: Date; deleting: boolean; onDelete: () => void }>) {
  return (
    <li className={cn("flex min-w-0 items-start gap-2.5 rounded-xl border bg-muted/40 p-2.5", fresh && "border-primary/40 bg-primary/5")}>
      <PersonAvatar item={w.author} className={large ? "h-9 w-9" : "h-7 w-7"} fallbackClassName="text-[10px]" />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
          <span className="truncate font-semibold">{w.mine ? "You" : w.author.name}</span>
          <time dateTime={w.createdAt} title={new Date(w.createdAt).toLocaleString()} className="text-muted-foreground">
            {wishTimeLabel(w.createdAt, now)}
          </time>
          {fresh && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold uppercase leading-4 text-primary-foreground">New</span>}
        </p>
        {/* Plain text: React escapes it; pre-line keeps the author's line breaks. */}
        <p className="mt-0.5 whitespace-pre-line break-words text-sm">{w.body}</p>
      </div>
      {w.canDelete && (
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" disabled={deleting} aria-label={w.mine ? "Delete your wish" : `Delete ${w.author.name}'s wish`} onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}

function emptyWishesText(isMe: boolean, canWish: boolean): string {
  if (isMe) return "No wishes yet. When colleagues send some, you get a notification and they show here.";
  return canWish ? "No wishes yet. Be the first." : "No wishes yet.";
}
