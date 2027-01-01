/**
 * WHAT: the holidays of the workspace's own calendars with the design each one shows on the phone Home: a still picture, on or
 * off, preview, edit, a draft from AI and "put back". The two switches above it are saved with the attendance settings.
 * WHO renders this: AttendancePeopleSections.tsx, People (HR) > Welcome moments on Home.
 */
import { WELCOME_AI_AT_ONCE, type HolidayWelcomeCard, type WelcomeMomentsAdmin } from "@timesheet/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Loader2, MoreHorizontal, Pencil, Play, RotateCcw, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CardError } from "../../components/attendance/attendance-ui";
import { HolidayStill } from "../../components/phone/home/welcome-moments";
import { Button } from "../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../components/ui/dropdown-menu";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { runInBackground } from "../../lib/run-in-background";
import { WELCOME_MOMENTS_KEY, welcomeMomentsApi } from "../../lib/welcome-moments-api";
import { AiDialog, DraftDialog, EditDialog, PreviewDialog } from "./WelcomeMomentsDialogs";

const serverSays = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
const refused = (err: unknown) => (err as { response?: { status?: number } })?.response?.status === 403;
const AI_SETTINGS = "/app/settings?tab=ai&section=capabilities&area=people";
const HOLIDAYS = "/app/settings?tab=attendance&section=holidays";
const POLL_MS = 4000;

const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

type Open = { what: "preview" | "edit" | "ai" | "draft"; key: string } | null;

function useHolidayDesigns() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: WELCOME_MOMENTS_KEY,
    queryFn: welcomeMomentsApi.list,
    retry: false,
    // Drafts are written in the background: ask again while one is on its way.
    refetchInterval: (q) => (q.state.data?.holidays.some((h) => h.creating) ? POLL_MS : false)
  });
  const replace = (next: HolidayWelcomeCard) =>
    client.setQueryData<WelcomeMomentsAdmin>(WELCOME_MOMENTS_KEY, (old) => old && { ...old, holidays: old.holidays.map((h) => (h.key === next.key ? next : h)) });
  const reload = () => runInBackground(client.invalidateQueries({ queryKey: WELCOME_MOMENTS_KEY }));
  const act = useMutation({
    mutationFn: (a: { run: () => Promise<HolidayWelcomeCard>; done?: string }) => a.run(),
    onSuccess: (next, a) => {
      replace(next);
      if (a.done) toast.success(a.done);
    },
    onError: (err) => {
      toast.error("That did not work", { description: serverSays(err, "Nothing was changed.") });
      reload();
    }
  });
  const missing = useMutation({
    mutationFn: welcomeMomentsApi.createMissing,
    onSuccess: ({ started, left }) => {
      toast.success(`AI is creating ${started} ${started === 1 ? "design" : "designs"}`, { description: left > 0 ? `${left} more can be done after these.` : undefined });
      reload();
    },
    onError: (err) => toast.error("That did not work", { description: serverSays(err, "Nothing was changed.") })
  });
  return { query, act, missing };
}

function Chip({ children, strong }: Readonly<{ children: ReactNode; strong?: boolean }>) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${strong ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>{children}</span>;
}

const SOURCE = { BUILT_IN: "App design", AI: "Made with AI", ADMIN: "Edited" } as const;

function Chips({ card }: Readonly<{ card: HolidayWelcomeCard }>) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {card.generic ? <Chip>No design of its own yet</Chip> : <Chip>{SOURCE[card.source]}</Chip>}
      {card.solemn && <Chip>Quiet day</Chip>}
      {card.draft && <Chip strong>Draft waiting</Chip>}
    </div>
  );
}

function When({ card }: Readonly<{ card: HolidayWelcomeCard }>) {
  const first = card.dates[0];
  if (!first) return null;
  const more = card.dates.length - 1;
  const others = `${more} more ${more === 1 ? "date" : "dates"}`;
  return (
    <p className="text-xs text-muted-foreground">
      {day(first.date)}
      {first.optional ? ", optional" : ""}
      {first.calendars.length ? ` · ${first.calendars.join(", ")}` : ""}
      {more > 0 ? ` · ${others}` : ""}
    </p>
  );
}

interface CardProps {
  card: HolidayWelcomeCard;
  readOnly: boolean;
  busy: boolean;
  aiOff: boolean;
  open: (what: NonNullable<Open>["what"]) => void;
  run: (a: { run: () => Promise<HolidayWelcomeCard>; done?: string }) => void;
}

function HolidayCard({ card, readOnly, busy, aiOff, open, run }: Readonly<CardProps>) {
  const locked = readOnly || busy;
  const canPutBack = card.source !== "BUILT_IN" && card.hasBuiltIn;
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3" data-testid={`holiday-${card.key}`}>
      <button type="button" className="focus-ring relative block aspect-[4/3] w-full overflow-hidden rounded-lg" aria-label={`Preview ${card.title}`} onClick={() => open("preview")}>
        <HolidayStill recipe={card.recipe} year={Number(card.dates[0]?.date.slice(0, 4)) || new Date().getFullYear()} className={card.enabled ? "" : "opacity-40 grayscale"} />
        {card.creating && (
          <span className="absolute inset-0 grid place-items-center bg-background/70">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              AI is creating…
            </span>
          </span>
        )}
      </button>
      <div className="flex min-h-[48px] min-w-0 items-center justify-between gap-2">
        <h4 className="min-w-0 break-words text-sm font-semibold">{card.title}</h4>
        <Switch
          aria-label={`Show a welcome on ${card.title}`}
          checked={card.enabled}
          disabled={locked}
          onCheckedChange={(enabled) => run({ run: () => welcomeMomentsApi.change(card.key, { enabled }), done: `${card.title}: ${enabled ? "on" : "off"}` })}
        />
      </div>
      <When card={card} />
      <Chips card={card} />
      {card.problem && (
        <p role="alert" className="text-xs text-destructive-ink">
          {card.problem}
        </p>
      )}
      <div className="mt-auto flex gap-2 pt-1">
        {card.draft && (
          <Button className="min-h-[48px] min-w-0 flex-1" onClick={() => open("draft")}>
            Review draft
          </Button>
        )}
        <Button variant="outline" className="min-h-[48px] min-w-0 flex-1" onClick={() => open("preview")}>
          <Play className="h-4 w-4" aria-hidden="true" />
          Preview
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="min-h-[48px] shrink-0" aria-label={`More for ${card.title}`}>
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              More
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="min-h-[48px] gap-2" disabled={locked} onSelect={() => open("edit")}>
              <Pencil className="h-4 w-4" aria-hidden="true" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-[48px] gap-2" disabled={locked || aiOff || card.creating} onSelect={() => open("ai")}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Create with AI
            </DropdownMenuItem>
            {canPutBack && (
              <DropdownMenuItem className="min-h-[48px] gap-2" disabled={locked} onSelect={() => run({ run: () => welcomeMomentsApi.putBack(card.key), done: "The app's design is back" })}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Put back
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function NoHolidays() {
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-dashed border-border p-6 text-center">
      <CalendarRange className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-semibold">No holidays in your calendar yet</p>
      <Link to={HOLIDAYS} className="focus-ring inline-flex min-h-[48px] items-center rounded text-sm font-medium text-primary underline">
        Add them to a holiday calendar
      </Link>
    </div>
  );
}

function AiBar({ data, readOnly, starting, createMissing }: Readonly<{ data: WelcomeMomentsAdmin; readOnly: boolean; starting: boolean; createMissing: () => void }>) {
  if (data.aiOff) {
    return (
      <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        {data.aiOff} The app's own designs are used.{" "}
        <Link to={AI_SETTINGS} className="focus-ring inline-flex min-h-[48px] items-center rounded font-medium text-primary underline">
          Open AI settings (super admin)
        </Link>
      </p>
    );
  }
  const without = data.holidays.filter((h) => h.generic && !h.draft && !h.creating).length;
  if (without === 0) return null;
  const now = Math.min(without, WELCOME_AI_AT_ONCE);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <p className="min-w-0 text-sm">
        {without} {without === 1 ? "holiday has no design of its own." : "holidays have no design of their own."}
      </p>
      <Button className="min-h-[48px]" disabled={readOnly || starting} onClick={createMissing}>
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        {starting ? "Starting…" : `Create ${now} with AI`}
      </Button>
    </div>
  );
}

export function WelcomeMomentsSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const { query, act, missing } = useHolidayDesigns();
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);

  if (query.isLoading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="status" aria-label="Loading holiday designs">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-64 w-full" />
        ))}
      </div>
    );
  }
  if (!query.data) {
    if (refused(query.error)) return <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">Only a super admin, or an HR Admin who may change HR settings, can change holiday designs.</p>;
    return <CardError message="The holiday designs could not be loaded." onRetry={() => runInBackground(query.refetch())} />;
  }

  const data = query.data;
  const card = open && data.holidays.find((h) => h.key === open.key);
  const run = act.mutate;
  /** Closes the window once the server has said yes. */
  const runAndClose = (a: Parameters<typeof run>[0]) => run(a, { onSuccess: close });
  return (
    <div className="grid min-w-0 gap-3">
      <h3 className="text-sm font-semibold">Holiday designs</h3>
      <p className="text-xs text-muted-foreground">Every holiday of this year and next in your holiday calendars. Changes here are saved at once.</p>
      {data.holidays.length === 0 ? (
        <NoHolidays />
      ) : (
        <>
          <AiBar data={data} readOnly={readOnly} starting={missing.isPending} createMissing={() => missing.mutate()} />
          <ul className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {data.holidays.map((h) => (
              <HolidayCard key={h.key} card={h} readOnly={readOnly} busy={act.isPending} aiOff={Boolean(data.aiOff)} open={(what) => setOpen({ what, key: h.key })} run={run} />
            ))}
          </ul>
        </>
      )}
      {card && open.what === "preview" && <PreviewDialog card={card} close={close} />}
      {card && open.what === "edit" && (
        <EditDialog card={card} busy={act.isPending} close={close} save={(recipe) => runAndClose({ run: () => welcomeMomentsApi.change(card.key, { recipe }), done: "Design saved" })} />
      )}
      {card && open.what === "ai" && (
        <AiDialog card={card} busy={act.isPending} close={close} create={(wish) => runAndClose({ run: () => welcomeMomentsApi.createWithAi(card.key, wish || undefined), done: "Draft ready to review" })} />
      )}
      {card && open.what === "draft" && (
        <DraftDialog
          card={card}
          busy={act.isPending}
          close={close}
          use={() => runAndClose({ run: () => welcomeMomentsApi.useDraft(card.key, card.updatedAt), done: "The new design is in use" })}
          drop={() => runAndClose({ run: () => welcomeMomentsApi.dropDraft(card.key), done: "Draft thrown away" })}
        />
      )}
    </div>
  );
}
