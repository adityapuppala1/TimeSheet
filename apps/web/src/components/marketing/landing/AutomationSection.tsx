/**
 * WHAT: "Runs on its own" (`#automation`): a 24-hour timeline of the scheduled jobs the product runs
 * without anyone starting them, a marker that visits each in turn, and a second row for the jobs whose
 * schedule you set (or that run every few minutes).
 *
 * THE DATA is `TIMED_JOBS` and `FLEX_JOBS` in automation-data.ts; every time is the one in the worker's
 * own cron string, named beside it. A job whose schedule is configurable prints the knob, not a time.
 * No saving, percentage or "while you sleep" claim: it states what runs and when.
 *
 * LAYOUT. From `lg` up: a 24-hour bar with a dot per timed job and a marker, then a grid of cards. Below
 * `lg`: the bar is hidden and the cards become a vertical timeline, the active card carrying the marker.
 *
 * MOTION. A timer (every 2.2 s) advances the active job while the section is on screen, the tab is
 * visible and motion is allowed. The marker moves by `translate` (a CSS variable in `cqw` units), the
 * active card gets a ring. Reduced motion: no timer, no marker, every card fully readable.
 */
import { CalendarClock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { clock, FLEX_JOBS, TIMED_JOBS } from "./automation-data";
import { SectionHead } from "./SectionHead";
import { pillFor } from "./tier-gates";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";

const STEP_MS = 2200;
const HOUR_TICKS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

/** Percent across the day. */
const pct = (minutes: number) => (minutes / 1440) * 100;

function Pill({ gate }: { gate: Parameters<typeof pillFor>[0] }) {
  const label = pillFor(gate);
  if (!label) return null;
  return <span className="rounded bg-[hsl(var(--lc1)/0.12)] px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide text-[hsl(var(--lc1))]">{label}</span>;
}

export function AutomationSection() {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const reduced = usePrefersReducedMotion();
  const [active, setActive] = useState(0);
  const running = onScreen && !reduced;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setActive((i) => (i + 1) % TIMED_JOBS.length), STEP_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  const current = TIMED_JOBS[active]!;

  return (
    <div ref={ref} data-paused={!onScreen}>
      <Reveal>
        <SectionHead
          eyebrow="Automation"
          title="Runs on its own"
          lead="Reminders, escalations, digests and roll-ups are scheduled jobs, not somebody's Friday chore. These are the ones that ship, with the times they use."
        />
      </Reveal>

      <Reveal delay={80} className="mt-12">
        {/* The 24-hour bar. Decorative: the cards below carry every fact in text. */}
        <div aria-hidden className="landing-clock relative mx-auto hidden h-16 max-w-5xl lg:block">
          <div className="absolute inset-x-0 top-7 h-px bg-border" />
          {HOUR_TICKS.map((h) => (
            <span key={h} className="absolute top-8 -translate-x-1/2 font-mono text-[11px] text-muted-foreground" style={{ left: `${pct(h * 60)}%` }}>
              {String(h % 24).padStart(2, "0")}
            </span>
          ))}
          {TIMED_JOBS.map((job, i) => (
            <span
              key={job.id}
              className={cn(
                "absolute top-[22px] h-3 w-3 -translate-x-1/2 rounded-full border-2 border-primary bg-background transition-colors duration-300",
                i === active && running && "bg-primary"
              )}
              style={{ left: `${pct(job.at)}%` }}
            />
          ))}
          {running && (
            <div className="landing-marker absolute left-0 top-0 h-full" style={{ ["--at" as string]: `${pct(current.at)}` }}>
              <span className="absolute -top-0.5 left-0 -translate-x-1/2 rounded bg-primary px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary-foreground">
                {clock(current.at)}
              </span>
              <span className="absolute left-0 top-4 h-8 w-0.5 -translate-x-1/2 rounded bg-primary" />
            </div>
          )}
        </div>
        <p className="mt-2 text-center font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          <CalendarClock className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
          Default times, on the server's clock
        </p>
      </Reveal>

      <ol className="relative mt-8 grid gap-3 border-l border-border pl-5 sm:grid-cols-2 lg:grid-cols-4 lg:border-l-0 lg:pl-0">
        {TIMED_JOBS.map((job, i) => {
          const on = running && i === active;
          return (
            <li key={job.id} className="relative min-w-0">
              <span aria-hidden className={cn("absolute -left-[27px] top-5 h-2.5 w-2.5 rounded-full border-2 border-primary bg-background lg:hidden", on && "bg-primary")} />
              <Reveal delay={(i % 4) * 60} className="h-full">
                <div
                  data-on={on}
                  className="landing-job flex h-full flex-col rounded-xl border border-border bg-card p-4 shadow-soft"
                >
                  <p className="flex flex-wrap items-center gap-2 font-mono text-xs font-medium text-[hsl(var(--lc1))]">
                    <span className="text-sm font-semibold">{clock(job.at)}</span>
                    <span className="uppercase tracking-wider text-muted-foreground">{job.when}</span>
                  </p>
                  <h3 className="mt-1.5 text-sm font-semibold">{job.title}</h3>
                  <p className="mt-1 flex-1 text-[13px] leading-6 text-muted-foreground">{job.body}</p>
                  {job.gate && (
                    <p className="mt-2">
                      <Pill gate={job.gate} />
                    </p>
                  )}
                </div>
              </Reveal>
            </li>
          );
        })}
      </ol>

      <Reveal delay={60} className="mt-10">
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Every few minutes, or on a schedule you set</p>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {FLEX_JOBS.map((job) => (
            <li key={job.id} className="min-w-0 rounded-xl border border-dashed border-border bg-card/60 p-4">
              <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[hsl(var(--lc1))]">{job.cadence}</p>
              <h3 className="mt-1.5 text-sm font-semibold">{job.title}</h3>
              <p className="mt-1 text-[13px] leading-6 text-muted-foreground">{job.body}</p>
              {job.gate && (
                <p className="mt-2">
                  <Pill gate={job.gate} />
                </p>
              )}
            </li>
          ))}
        </ul>
      </Reveal>
    </div>
  );
}
