/**
 * WHAT: the "Five tools. Five versions of the truth." section (`#why`): the argument in words on the
 * left, and on the right a picture that switches between "before" (five separate tools drifting
 * apart, a not-equal badge, broken wires) and "with TimeSphere" (one sphere, five areas orbiting it).
 *
 * BEHAVIOUR. It starts on "before", switches itself to the merged state ONCE when the picture is
 * mostly on screen (so the reader sees the change happen), and from then on the toggle is in charge:
 * once somebody has pressed it, the page never switches it for them. Under reduced motion there is no
 * automatic switch at all - the picture is still, and the toggle does the work.
 *
 * THE COUNTERS ARE AN ILLUSTRATION, NOT A STATISTIC (docs/MARKETING_PAGES.md: no invented numbers).
 * "5 tools, 5 sign-ins, 4 copies" restates the five-tool picture beside it; it is not measured and
 * the caption under it says so. The merged side ("1 record, 1 sign-in, 0 copies") is what the product
 * is built to do, not a benchmark.
 *
 * The tile contents ("estimate: 120 h", "v7_FINAL_real.xlsx") are made-up examples of the kind of
 * thing each tool holds, in the same spirit.
 */
import { Clock, FileSpreadsheet, FolderOpen, Gauge, Layers, MapPin, Orbit, Ticket, Users } from "lucide-react";
import type { ComponentType, CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

type IconType = ComponentType<{ className?: string }>;

const PAIN: Array<{ icon: IconType; lead: string; rest: string }> = [
  { icon: Gauge, lead: "Estimates never meet actuals.", rest: "The project tool guesses effort and nobody checks it against approved hours." },
  { icon: Clock, lead: "Attendance and timesheets disagree.", rest: "On site for six hours, nine hours logged - and nobody can say which is right." },
  { icon: Users, lead: "HR is an island.", rest: "Leave, probation and exits never reach the plan or payroll." }
];

/** The five tiles of the "before" picture. `left`/`top` are percentages of the stage. */
const TOOLS: Array<{ icon: IconType; name: string; sub: string; left: string; top: string; rotate: string; tone: string }> = [
  { icon: Layers, name: "Project planner", sub: "estimate: 120 h", left: "2%", top: "4%", rotate: "-4deg", tone: "text-info" },
  { icon: Ticket, name: "Ticket tracker", sub: "42 open, 0 hours", left: "58%", top: "0%", rotate: "3deg", tone: "text-warning" },
  { icon: FileSpreadsheet, name: "Timesheet.xlsx", sub: "v7_FINAL_real.xlsx", left: "0%", top: "56%", rotate: "3deg", tone: "text-primary" },
  { icon: Clock, name: "Punch clock", sub: "exported monthly", left: "62%", top: "40%", rotate: "-3deg", tone: "text-success" },
  { icon: FolderOpen, name: "HR folder", sub: "Offer_letter(3).pdf", left: "28%", top: "80%", rotate: "-2deg", tone: "text-muted-foreground" }
];

/** The five areas that orbit the sphere once everything is one record. `angle` is where each starts. */
const ORBIT: Array<{ icon: IconType; label: string; angle: number; tone: string }> = [
  { icon: Layers, label: "Plan", angle: 0, tone: "text-info" },
  { icon: Ticket, label: "Tickets", angle: 72, tone: "text-warning" },
  { icon: Clock, label: "Hours", angle: 144, tone: "text-primary" },
  { icon: MapPin, label: "Attendance", angle: 216, tone: "text-success" },
  { icon: Users, label: "People", angle: 288, tone: "text-muted-foreground" }
];

const BEFORE = [
  { n: 5, label: "tools" },
  { n: 5, label: "sign-ins" },
  { n: 4, label: "copies to reconcile" }
];
const AFTER = [
  { n: 1, label: "record" },
  { n: 1, label: "sign-in" },
  { n: 0, label: "copies to reconcile" }
];

/** A number that ticks to its new value one step at a time (not at all under reduced motion). */
function RollingNumber({ value, delayMs, reduced, className }: { value: number; delayMs: number; reduced: boolean; className?: string }) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);

  useEffect(() => {
    if (reduced) {
      current.current = value;
      setShown(value);
      return;
    }
    let interval: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      interval = setInterval(() => {
        if (current.current === value) {
          clearInterval(interval);
          return;
        }
        current.current += value > current.current ? 1 : -1;
        setShown(current.current);
        if (current.current === value) clearInterval(interval);
      }, 150);
    }, delayMs);
    return () => {
      clearTimeout(start);
      clearInterval(interval);
    };
  }, [value, delayMs, reduced]);

  return <b className={className}>{shown}</b>;
}

export function WhySection() {
  const reduced = usePrefersReducedMotion();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const live = useOnScreen(stageRef);
  const [merged, setMerged] = useState(false);
  const touched = useRef(false);

  // One automatic switch, when the picture is mostly in view. Never after the reader has used the toggle.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || reduced || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        timer = setTimeout(() => {
          if (!touched.current) setMerged(true);
        }, 1700);
        observer.disconnect();
      },
      { threshold: 0.6 }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [reduced]);

  function choose(next: boolean) {
    touched.current = true;
    setMerged(next);
  }

  const values = merged ? AFTER : BEFORE;
  const summary = merged
    ? "With TimeSphere: one record, one sign-in, no copies to reconcile."
    : "Before: five tools, five sign-ins, four copies to reconcile.";

  return (
    <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
      <Reveal>
        <SectionHead
          align="left"
          eyebrow="Why TimeSphere exists"
          title="Five tools. Five versions of the truth."
          lead="The plan lives in one app, tickets in another, hours in a spreadsheet, attendance on a punch clock and HR in a drawer. When a client asks what they are paying for, somebody exports all of it and reconciles it by hand, and the numbers still disagree."
        />
        <ul className="mt-6 grid gap-3.5">
          {PAIN.map(({ icon: Icon, lead, rest }) => (
            <li key={lead} className="grid grid-cols-[2.125rem_1fr] gap-3 text-[15px] leading-6 text-muted-foreground">
              <span className="grid h-[2.125rem] w-[2.125rem] place-items-center rounded-lg border border-border bg-card text-primary">
                <Icon className="h-4 w-4" aria-hidden />
              </span>
              <span>
                <b className="font-semibold text-foreground">{lead}</b> {rest}
              </span>
            </li>
          ))}
        </ul>
        <div role="group" aria-label="Show the picture before or with TimeSphere" className="mt-7 inline-flex gap-1 rounded-lg border border-border bg-card p-1">
          {[
            { id: false, label: "Before" },
            { id: true, label: "With TimeSphere" }
          ].map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={merged === option.id}
              onClick={() => choose(option.id)}
              className={cn(
                "rounded-md px-3.5 py-2 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                merged === option.id ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </Reveal>

      <Reveal delay={120}>
        <div>
          <p className="sr-only" aria-live="polite">
            {summary}
          </p>
          <div
            ref={stageRef}
            data-merged={merged}
            data-paused={!live}
            aria-hidden
            className="landing-why relative mx-auto h-[380px] w-full max-w-[34rem] sm:h-[440px]"
          >
            <svg className="landing-wire pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 500 440" preserveAspectRatio="none">
              <g stroke="hsl(var(--destructive) / 0.4)" strokeDasharray="4 6" fill="none">
                <path d="M110 60 C300 100 200 240 380 210" />
                <path d="M90 290 C200 200 300 360 400 80" />
                <path d="M120 390 C260 320 220 120 380 360" />
                <path d="M380 210 L120 390" />
              </g>
            </svg>

            {TOOLS.map(({ icon: Icon, name, sub, left, top, rotate, tone }, i) => (
              <div
                key={name}
                className="landing-tool absolute w-[9.5rem] rounded-xl border border-border bg-card p-3 text-xs shadow-lg sm:w-[11.5rem] sm:p-3.5 sm:text-[13px]"
                style={{ left, top, rotate, animationDelay: `${-i * 1.1}s` } as CSSProperties}
              >
                <div className="flex items-center gap-2 font-semibold">
                  <Icon className={cn("h-4 w-4", tone)} />
                  {name}
                </div>
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">{sub}</div>
              </div>
            ))}

            <span className="landing-neq absolute left-1/2 top-[47%] z-10 -ml-[23px] -mt-[23px] grid h-[46px] w-[46px] place-items-center rounded-full border border-destructive/40 bg-card font-mono text-[22px] font-semibold text-destructive">
              ≠
            </span>

            <div className="landing-orb pointer-events-none absolute left-1/2 top-1/2 h-0 w-0">
              <i className="landing-orb-ring absolute -ml-[190px] -mt-[190px] h-[380px] w-[380px] rounded-full border border-dashed border-primary/40 max-[720px]:-ml-[124px] max-[720px]:-mt-[124px] max-[720px]:h-[248px] max-[720px]:w-[248px]" />
              <i className="landing-orb-wave absolute -ml-[115px] -mt-[115px] h-[230px] w-[230px] rounded-full border-[1.5px] border-primary max-[720px]:-ml-[84px] max-[720px]:-mt-[84px] max-[720px]:h-[168px] max-[720px]:w-[168px]" />
              <i className="landing-orb-wave absolute -ml-[115px] -mt-[115px] h-[230px] w-[230px] rounded-full border-[1.5px] border-primary max-[720px]:-ml-[84px] max-[720px]:-mt-[84px] max-[720px]:h-[168px] max-[720px]:w-[168px]" />
              <div className="landing-orb-spin absolute left-0 top-0 h-0 w-0">
                {ORBIT.map(({ icon: Icon, label, angle, tone }) => (
                  <span key={label} className="landing-orbit-chip" style={{ "--a": `${angle}deg` } as CSSProperties}>
                    <span className="inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-3 text-xs font-semibold shadow-lg max-[720px]:h-7 max-[720px]:px-2 max-[720px]:text-[11px]">
                      <Icon className={cn("h-3.5 w-3.5", tone)} />
                      {label}
                    </span>
                  </span>
                ))}
              </div>
            </div>

            {/* The sphere itself: a fixed navy disc in both themes (landing-dark re-declares the palette). */}
            <div className="landing-core landing-dark absolute left-1/2 top-1/2 -ml-[115px] -mt-[115px] grid h-[230px] w-[230px] place-items-center rounded-full text-center shadow-glow ring-[10px] ring-primary/10 max-[720px]:-ml-[84px] max-[720px]:-mt-[84px] max-[720px]:h-[168px] max-[720px]:w-[168px]">
              <div>
                <Orbit className="mx-auto mb-2 h-10 w-10 text-primary max-[720px]:h-8 max-[720px]:w-8" />
                <div className="text-xl font-semibold max-[720px]:text-base">TimeSphere</div>
                <div className="mt-0.5 font-mono text-xs text-muted-foreground">one record</div>
              </div>
            </div>

          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-2.5">
            {values.map(({ n, label }, i) => (
              <div
                key={i}
                className={cn(
                  "flex items-baseline gap-2 rounded-xl border bg-card px-3.5 py-2 text-[13px] text-muted-foreground transition-colors duration-700",
                  merged ? "border-primary/40" : "border-destructive/30"
                )}
              >
                <RollingNumber
                  value={n}
                  delayMs={merged ? 700 : 0}
                  reduced={reduced}
                  className={cn("min-w-[0.7em] text-center text-[22px] font-semibold tracking-tight transition-colors duration-700", merged ? "text-primary" : "text-destructive")}
                />
                <span>{label}</span>
              </div>
            ))}
          </div>
          <p className="mx-auto mt-3 max-w-[34rem] text-center text-xs text-muted-foreground">
            An illustration of the problem, not a measured figure.
          </p>
        </div>
      </Reveal>
    </div>
  );
}
