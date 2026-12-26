/**
 * WHAT: "A day in TimeSphere" (`#day`): six steps along one working day and a dark stage that plays a
 * small animated demo of the active step (scenes: DayScenes.tsx).
 *
 * BEHAVIOUR.
 *  - It advances itself every 7 seconds, but only while the stage is on screen, the tab is visible,
 *    the reader has not asked for reduced motion, and nobody is hovering the section or has keyboard
 *    focus inside it. Under reduced motion it never moves by itself; the steps still work.
 *  - Clicking a step jumps there (and restarts the 7 seconds). Arrow keys, Home and End move between
 *    steps. It is a real tablist: one tab stop, selection follows focus, the stage is the tabpanel.
 *  - Under 1080px the steps become one swipeable row of pills; the descriptions are hidden there.
 *
 * THE PLAN PILL IS DERIVED. `planTiers` is computed by Landing.tsx from `PLAN_TIER_LIMITS` (the
 * lowest plan that switches the step's capability on, `lowestTierFor`), never typed here. A step with
 * no provable single gate gets NO pill rather than "Every plan": the CI-results step has no entry in
 * `PlanTierLimits` (the pricing table writes its tier by hand), the MCP server is switched on by an
 * admin rather than by plan, and the week step spans timesheets (all plans) and attendance payroll.
 *
 * Everything shown on the stage is demo data and the stage says "demo".
 */
import type { ComponentType, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { CiScene, FaceScene, McpScene, SiteScene, StudioScene, WeekScene } from "./DayScenes";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

export type DayStepId = "face" | "site" | "ci" | "studio" | "mcp" | "week";

interface DayStep {
  id: DayStepId;
  time: string;
  title: string;
  body: string;
  Scene: ComponentType;
}

const STEPS: DayStep[] = [
  {
    id: "face",
    time: "09:02",
    title: "Face check-in",
    body: "A liveness prompt asks for a head turn, so a photo of a face does not pass.",
    Scene: FaceScene
  },
  {
    id: "site",
    time: "09:03",
    title: "On site, or at the kiosk",
    body: "The punch can record which work site it came from. A shared screen shows a code people scan with their own phone.",
    Scene: SiteScene
  },
  {
    id: "ci",
    time: "11:40",
    title: "A build fails, a scan finds something",
    body: "Your CI posts results to your webhook. A failing build gets a severity and likely root cause, a serious finding is judged real or not, and a GitHub pull request gets a summary.",
    Scene: CiScene
  },
  {
    id: "studio",
    time: "14:10",
    title: "An idea becomes tickets",
    body: "Requirements Studio interviews you, writes the document and proposes tickets you accept one by one.",
    Scene: StudioScene
  },
  {
    id: "mcp",
    time: "16:30",
    title: "Your AI client does the admin",
    body: "Once an admin switches the MCP server on, your AI client calls the same tools a person would, as you.",
    Scene: McpScene
  },
  {
    id: "week",
    time: "17:50",
    title: "The week is ready",
    body: "Hours sit against tickets and the manager approves. Where payroll is on, it gets its export.",
    Scene: WeekScene
  }
];

const STEP_MS = 7000;

/** "Team" -> "Team plan and up"; the top tier has nothing above it. */
function planPill(tier: string): string {
  return tier === "Enterprise" ? "Enterprise plan" : `${tier} plan and up`;
}

/** True at the width the layout switches to a vertical rail (min-[1081px]); watched, not sampled. */
function useWideLayout(): boolean {
  const query = "(min-width: 1081px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches);
    setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

export function DayInTimeSphere({ planTiers }: { planTiers: Partial<Record<DayStepId, string>> }) {
  const reduced = usePrefersReducedMotion();
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState(false);
  const wide = useWideLayout();
  const [focusHold, setFocusHold] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const firstRender = useRef(true);
  const live = useOnScreen(stageRef, 0.25);
  const running = live && !reduced && !hover && !focusHold;

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setActive((current) => (current + 1) % STEPS.length), STEP_MS);
    return () => clearTimeout(timer);
  }, [running, active]);

  // Keep the active pill in view in the horizontal row (and only there: never scroll the page).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const row = rowRef.current;
    const tab = tabRefs.current[active];
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2, behavior: reduced ? "auto" : "smooth" });
  }, [active, reduced]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % STEPS.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + STEPS.length) % STEPS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = STEPS.length - 1;
    else return;
    event.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  }

  const step = STEPS[active] ?? STEPS[0]!;
  const tier = planTiers[step.id];
  const Scene = step.Scene;

  return (
    <div>
      <Reveal>
        <SectionHead
          eyebrow="One working day"
          title="From the first clock-in to the approved week."
          lead="Follow one person through a day. Every step writes to the same record, so nothing is typed twice."
        />
      </Reveal>

      <Reveal delay={100} className="mt-12">
        <div
          className="grid items-stretch gap-4 min-[1081px]:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] min-[1081px]:gap-7"
          onPointerEnter={(event) => event.pointerType === "mouse" && setHover(true)}
          onPointerLeave={(event) => event.pointerType === "mouse" && setHover(false)}
          onFocus={(event) => setFocusHold(event.target.matches(":focus-visible"))}
          onBlur={() => setFocusHold(false)}
        >
          <div
            ref={rowRef}
            role="tablist"
            aria-orientation={wide ? "vertical" : "horizontal"}
            aria-label="A day in TimeSphere"
            className="landing-day-steps relative flex snap-x snap-proximity gap-2 overflow-x-auto pb-2 min-[1081px]:flex-col min-[1081px]:justify-center min-[1081px]:gap-1.5 min-[1081px]:overflow-visible min-[1081px]:pb-0"
          >
            {STEPS.map((s, index) => {
              const on = index === active;
              return (
                <button
                  key={s.id}
                  ref={(el) => {
                    tabRefs.current[index] = el;
                  }}
                  id={`day-tab-${s.id}`}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  aria-controls="day-panel"
                  aria-label={`${s.title}, ${s.time}`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setActive(index)}
                  onKeyDown={(event) => onKeyDown(event, index)}
                  className={cn(
                    "relative flex shrink-0 snap-center items-center gap-2 overflow-hidden rounded-full border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    "min-[1081px]:grid min-[1081px]:grid-cols-[3.4rem_1fr] min-[1081px]:items-start min-[1081px]:gap-3 min-[1081px]:rounded-xl min-[1081px]:px-4 min-[1081px]:py-3.5",
                    on ? "border-border bg-card shadow-lg" : "border-border min-[1081px]:border-transparent min-[1081px]:hover:bg-card/60"
                  )}
                >
                  <time className={cn("font-mono text-[13px] min-[1081px]:pt-0.5", on ? "text-primary" : "text-muted-foreground")}>{s.time}</time>
                  <span className="min-w-0">
                    <b className="block whitespace-nowrap text-sm font-semibold min-[1081px]:whitespace-normal min-[1081px]:text-base">{s.title}</b>
                    {on && (
                      <small className="mt-1 hidden text-[13.5px] leading-snug text-muted-foreground motion-safe:animate-in motion-safe:fade-in min-[1081px]:block">
                        {s.body}
                      </small>
                    )}
                  </span>
                  {on && running && <i key={s.id} aria-hidden className="landing-step-bar absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
                </button>
              );
            })}
          </div>

          <div
            ref={stageRef}
            data-paused={!live}
            className="landing-dark relative flex min-h-[46rem] flex-col overflow-hidden rounded-2xl border border-border shadow-2xl md:min-h-[30rem]"
          >
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(hsl(var(--foreground)/0.08)_1px,transparent_1px)] bg-[length:22px_22px] [mask-image:radial-gradient(ellipse_at_50%_40%,#000,transparent_75%)]"
            />
            <div className="relative z-10 flex flex-wrap items-center gap-2.5 px-5 pt-4 font-mono text-xs uppercase tracking-[0.08em] text-muted-foreground sm:px-6">
              <b className="text-[22px] font-medium tracking-normal text-primary">{step.time}</b>
              <span>Tuesday</span>
              {tier && (
                <span className="rounded-full border border-primary/40 px-2.5 py-1 text-[11px] normal-case tracking-[0.04em] text-primary">{planPill(tier)}</span>
              )}
              <em className="ml-auto flex items-center gap-1.5 not-italic">
                <span aria-hidden className="landing-blink h-[7px] w-[7px] rounded-full bg-success" />
                Demo
              </em>
            </div>
            <div
              id="day-panel"
              role="tabpanel"
              aria-labelledby={`day-tab-${step.id}`}
              tabIndex={0}
              className="relative z-10 flex-1 px-5 pb-6 pt-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-7"
            >
              <div key={step.id} className="h-full motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500">
                <Scene />
              </div>
            </div>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          The stage is a demo: names, times, hours and ticket ids are made up to show the shape of each step.
        </p>
      </Reveal>
    </div>
  );
}
