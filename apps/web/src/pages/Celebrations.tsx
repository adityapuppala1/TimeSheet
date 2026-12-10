/**
 * V28 Celebrations page (/app/celebrations): today's hero, this week's cards, the next 30 days, and
 * a wishes wall per occasion. Data: GET /attendance/celebrations?range=upcoming
 * (apps/api/src/services/celebrations-page.service.ts) — the same people the strip shows, with one
 * stored note per occasion and wish counts. Pure rules: lib/celebrations.ts.
 *
 * Motion (all of it switched off under prefers-reduced-motion — the CSS rules only exist inside a
 * no-preference block, and confetti is not mounted at all): staggered card entrance, hover lift,
 * one burst of confetti through lib/render-loop.ts, a slow gradient ring (a transform on an HTML
 * pseudo-element, which the compositor handles), and the card flip.
 *
 * Day and month only, never a year or an age.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Cake, CalendarClock, Loader2, MessageCircleHeart, PartyPopper, RotateCcw, Sparkles, Trash2, Trophy } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { initialsFor } from "../components/AccountMenu";
import { CelebrationConfetti } from "../components/attendance/CelebrationConfetti";
import {
  CELEBRATIONS_PAGE_KEY,
  CELEBRATIONS_WEEK_KEY,
  celebrationWishesKey,
  celebrationsApi,
  type CelebrationPageItem,
  type CelebrationsPage as PageData,
  type OccasionRef
} from "../components/attendance/Celebrations";
import { PageHeader } from "../components/PageHeader";
import { QueryState } from "../components/QueryState";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import {
  filterByTab,
  groupByWeek,
  heroLine,
  inDaysLabel,
  nextUp,
  occasionLine,
  weekdayLabel,
  WISH_MAX,
  wishLength,
  type CelebrationTab
} from "../lib/celebrations";
import { runInBackground } from "../lib/run-in-background";
import { usePrefersReducedMotion } from "../lib/use-motion";
import { cn } from "../lib/utils";
import { fileUrl } from "../services/api";
import { useAuthStore } from "../store/auth";

const errorMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
const refOf = (item: CelebrationPageItem): OccasionRef => ({ userId: item.userId, kind: item.kind, date: item.date });
const keyOf = (item: CelebrationPageItem) => `${item.userId}-${item.kind}-${item.date}`;

/** Polls while a note is being written, for about two minutes at most. */
const POLL_MS = 4000;
const MAX_POLLS = 30;

export function CelebrationsPage() {
  const reduced = usePrefersReducedMotion();
  const role = useAuthStore((s) => s.user?.role);
  const [tab, setTab] = useState<CelebrationTab>("ALL");
  const query = useQuery({
    queryKey: CELEBRATIONS_PAGE_KEY,
    queryFn: celebrationsApi.page,
    staleTime: 60_000,
    retry: false,
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.messagePending) && q.state.dataUpdateCount < MAX_POLLS ? POLL_MS : false)
  });

  return (
    <div className="grid min-w-0 gap-6">
      <PageHeader title="Celebrations" description="Birthdays and work anniversaries for the people you can see. Day and month only, never a year or an age." icon={PartyPopper} />
      <QueryState query={query} what="celebrations" loading={<PageSkeleton />}>
        {(data) =>
          data.enabled ? (
            <Tabs value={tab} onValueChange={(v) => setTab(v as CelebrationTab)} className="grid min-w-0 gap-6">
              <TabsList className="w-fit max-w-full flex-wrap">
                <TabsTrigger value="ALL">All</TabsTrigger>
                <TabsTrigger value="BIRTHDAY">Birthdays</TabsTrigger>
                <TabsTrigger value="ANNIVERSARY">Work anniversaries</TabsTrigger>
              </TabsList>
              {(["ALL", "BIRTHDAY", "ANNIVERSARY"] as const).map((t) => (
                <TabsContent key={t} value={t} className="mt-0 min-w-0">
                  <Sections data={data} tab={t} reduced={reduced} />
                </TabsContent>
              ))}
            </Tabs>
          ) : (
            <EmptyState
              icon={PartyPopper}
              title="Celebrations are switched off"
              description={
                role === "SUPER_ADMIN"
                  ? "Switch them on under Workspace settings → Attendance & Leave → Birthdays & anniversaries."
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
      <Skeleton className="h-48 w-full rounded-xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    </div>
  );
}

function Sections({ data, tab, reduced }: Readonly<{ data: PageData; tab: CelebrationTab; reduced: boolean }>) {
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
    <div className="grid min-w-0 gap-8">
      {todays.length > 0 && (
        <section aria-labelledby="celebrations-today" className="grid min-w-0 gap-3">
          <h2 id="celebrations-today" className="text-lg font-semibold">
            Today
          </h2>
          <div className={cn("grid min-w-0 gap-4", todays.length > 1 && "lg:grid-cols-2")}>
            {todays.map((item, i) => (
              <Hero key={keyOf(item)} item={item} confetti={!reduced && i === 0} />
            ))}
          </div>
        </section>
      )}
      {upNext && <NextUpCard item={upNext} today={today} />}

      {week.length > 0 && (
        <section aria-labelledby="celebrations-week" className="grid min-w-0 gap-3">
          <h2 id="celebrations-week" className="text-lg font-semibold">
            This week
          </h2>
          <ul className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {week.map((item, i) => (
              <li key={keyOf(item)} className="stagger-in min-w-0" style={{ "--stagger-delay": `${Math.min(i, 8) * 60}ms` } as CSSProperties}>
                <FlipCard item={item} today={today} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {later.length > 0 && (
        <section aria-labelledby="celebrations-later" className="grid min-w-0 gap-4">
          <h2 id="celebrations-later" className="text-lg font-semibold">
            Coming up
          </h2>
          {groupByWeek(later).map((group) => (
            <div key={group.weekStart} className="grid min-w-0 gap-2">
              <h3 className="text-sm font-medium text-muted-foreground">{group.label}</h3>
              <ul className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {group.items.map((item, i) => (
                  <li key={keyOf(item)} className="stagger-in min-w-0" style={{ "--stagger-delay": `${Math.min(i, 8) * 40}ms` } as CSSProperties}>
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

/* ------------------------------------------------------------------ *
 * Pieces
 * ------------------------------------------------------------------ */

function PersonAvatar({ item, className, fallbackClassName }: Readonly<{ item: Pick<CelebrationPageItem, "name" | "avatarUrl">; className?: string; fallbackClassName?: string }>) {
  const src = fileUrl(item.avatarUrl);
  return (
    <Avatar className={className}>
      {src && <AvatarImage src={src} alt="" />}
      <AvatarFallback className={fallbackClassName}>{initialsFor(item.name)}</AvatarFallback>
    </Avatar>
  );
}

function KindBadge({ kind, className }: Readonly<{ kind: CelebrationPageItem["kind"]; className?: string }>) {
  const Icon = kind === "BIRTHDAY" ? Cake : Trophy;
  return (
    <span
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 border-card shadow-sm",
        kind === "BIRTHDAY" ? "bg-accent text-accent-foreground" : "bg-primary text-primary-foreground",
        className
      )}
      title={kind === "BIRTHDAY" ? "Birthday" : "Work anniversary"}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">{kind === "BIRTHDAY" ? "Birthday" : "Work anniversary"}</span>
    </span>
  );
}

function NotePending({ className }: Readonly<{ className?: string }>) {
  return (
    <p className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)} role="status">
      <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
      Writing a note…
    </p>
  );
}

function Hero({ item, confetti }: Readonly<{ item: CelebrationPageItem; confetti: boolean }>) {
  const [showWishes, setShowWishes] = useState(false);
  const panelId = useId();
  return (
    <article className="celebration-hero relative min-w-0 overflow-hidden rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      {confetti && <CelebrationConfetti />}
      <div className="relative flex min-w-0 flex-col items-center gap-4 text-center sm:flex-row sm:items-center sm:text-left">
        <div className="relative shrink-0">
          <div className="celebration-ring">
            <PersonAvatar item={item} className="h-24 w-24 border-4 border-card sm:h-28 sm:w-28" fallbackClassName="text-2xl" />
          </div>
          <KindBadge kind={item.kind} className="absolute -bottom-1 -right-1 h-9 w-9" />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <p className="text-sm font-medium text-primary">{heroLine(item)}</p>
          <h3 className="break-words text-2xl font-semibold tracking-tight">{item.isMe ? "You" : item.name}</h3>
          {item.message ? (
            <p className="break-words text-sm leading-relaxed text-muted-foreground">{item.message.special}</p>
          ) : (
            item.messagePending && <NotePending />
          )}
        </div>
      </div>
      <div className="relative mt-4 flex flex-wrap items-center justify-center gap-2 sm:justify-end">
        <Button variant="outline" size="sm" aria-expanded={showWishes} aria-controls={panelId} onClick={() => setShowWishes((v) => !v)}>
          <MessageCircleHeart className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {wishesButtonLabel(item, showWishes)}
        </Button>
      </div>
      {showWishes && (
        <div id={panelId} className="relative mt-4 border-t pt-4">
          <WishesWall item={item} />
        </div>
      )}
    </article>
  );
}

function wishesButtonLabel(item: CelebrationPageItem, open: boolean): string {
  if (open) return "Hide wishes";
  const n = item.wishCount;
  if (item.canWish) return n > 0 ? `Send a wish (${n} so far)` : "Send a wish";
  return n > 0 ? `Wishes (${n})` : "Wishes";
}

function NextUpCard({ item, today }: Readonly<{ item: CelebrationPageItem; today: string }>) {
  return (
    <section aria-label="Next up" className="celebration-lift flex min-w-0 items-center gap-4 rounded-xl border bg-card p-4 shadow-sm">
      <div className="relative shrink-0">
        <PersonAvatar item={item} className="h-14 w-14" />
        <KindBadge kind={item.kind} className="absolute -bottom-1 -right-1 h-6 w-6" />
      </div>
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Nobody today · next up</p>
        <p className="break-words font-semibold">
          {item.isMe ? "You" : item.name} {inDaysLabel(item.date, today)}
        </p>
        <p className="text-sm text-muted-foreground">
          {occasionLine(item)} · {weekdayLabel(item.date)}
        </p>
      </div>
    </section>
  );
}

function FlipCard({ item, today }: Readonly<{ item: CelebrationPageItem; today: string }>) {
  const [flipped, setFlipped] = useState(false);
  const when = item.date === today ? "Today" : weekdayLabel(item.date);
  return (
    <div className="celebration-flip h-full min-w-0">
      <div className="celebration-flip-inner h-full" data-flipped={flipped}>
        {/* Front */}
        <article className="celebration-face celebration-lift flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm" aria-hidden={flipped} inert={flipped}>
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative shrink-0">
              <PersonAvatar item={item} className="h-14 w-14" />
              <KindBadge kind={item.kind} className="absolute -bottom-1 -right-1 h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate font-semibold">{item.isMe ? "You" : item.name}</h3>
              <p className="text-sm text-muted-foreground">
                {occasionLine(item)} · {when}
              </p>
            </div>
          </div>
          {item.message ? <p className="break-words text-sm">{item.message.short}</p> : item.messagePending && <NotePending />}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{item.wishCount === 1 ? "1 wish" : `${item.wishCount} wishes`}</span>
            <Button variant="ghost" size="sm" onClick={() => setFlipped(true)}>
              <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {item.canWish ? "Message & send a wish" : "Message & wishes"}
            </Button>
          </div>
        </article>
        {/* Back */}
        <article
          className="celebration-face celebration-back flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm"
          aria-hidden={!flipped}
          inert={!flipped}
          aria-label={backLabel(item)}
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <h3 className="truncate font-semibold">{item.isMe ? "You" : item.name}</h3>
            <Button variant="ghost" size="sm" onClick={() => setFlipped(false)}>
              <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Back
            </Button>
          </div>
          {item.message ? <p className="break-words text-sm leading-relaxed text-muted-foreground">{item.message.special}</p> : item.messagePending && <NotePending />}
          {flipped && <WishesWall item={item} compact />}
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
    <div className="celebration-lift flex min-w-0 items-center gap-3 rounded-lg border bg-card p-3">
      <div className="relative shrink-0">
        <PersonAvatar item={item} className="h-10 w-10" />
        <KindBadge kind={item.kind} className="absolute -bottom-1 -right-1 h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{item.isMe ? "You" : item.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {occasionLine(item)} · {weekdayLabel(item.date)} · {inDaysLabel(item.date, today)}
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The wishes wall
 * ------------------------------------------------------------------ */

function WishesWall({ item, compact = false }: Readonly<{ item: CelebrationPageItem; compact?: boolean }>) {
  const qc = useQueryClient();
  const occasion = refOf(item);
  const fieldId = useId();
  const [text, setText] = useState("");
  const wishes = useQuery({ queryKey: celebrationWishesKey(occasion), queryFn: () => celebrationsApi.wishes(occasion), retry: false, staleTime: 30_000 });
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

  return (
    <div className="grid min-w-0 gap-3">
      <h4 className="text-sm font-medium">Wishes</h4>
      <QueryState query={wishes} what="the wishes" compact loading={<Skeleton className="h-12 w-full" />}>
        {(data) => (
          <>
            {data.wishes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{data.canWish ? "No wishes yet. Be the first." : "No wishes yet."}</p>
            ) : (
              <ul className={cn("grid min-w-0 gap-2 overflow-y-auto pr-1", compact ? "max-h-56" : "max-h-80")}>
                {data.wishes.map((w) => (
                  <li key={w.id} className="flex min-w-0 items-start gap-2 rounded-lg bg-muted/50 p-2">
                    <PersonAvatar item={w.author} className="h-7 w-7" fallbackClassName="text-[10px]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">{w.mine ? "You" : w.author.name}</p>
                      {/* Plain text: React escapes it; pre-line keeps the author's line breaks. */}
                      <p className="whitespace-pre-line break-words text-sm">{w.body}</p>
                    </div>
                    {w.canDelete && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        disabled={remove.isPending}
                        aria-label={w.mine ? "Delete your wish" : `Delete ${w.author.name}'s wish`}
                        onClick={() => remove.mutate(w.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </li>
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
                  Your wish for {item.name}
                </label>
                <Textarea id={fieldId} value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={`Write a wish for ${item.name.split(/\s+/)[0]}…`} className="min-w-0 resize-none" />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("text-xs tabular-nums", tooLong ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
                    {length}/{WISH_MAX}
                  </span>
                  <Button type="submit" size="sm" disabled={post.isPending || length < 1 || tooLong}>
                    {post.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />}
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
