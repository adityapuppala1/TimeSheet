/**
 * WHAT: "What AI does in every module" (`#ai-modules`): six area cards (Timesheets, Tickets, Projects,
 * Attendance, HR, Platform), each listing what AI or plain automation does there, with a plan pill where
 * the capability is gated.
 *
 * THE DATA is `AI_MODULES` in ai-modules-data.ts, one line per registry capability, each worded from that
 * capability's own description. Pills come from `pillFor` (PLAN_TIER_LIMITS), never from text. Lines that
 * reach no model say "No AI" so the grid cannot be read as claiming more AI than there is.
 *
 * MOTION. One row per card lights in turn (every 1.6 s) while the section is on screen, the tab is visible
 * and motion is allowed. Lighting is opacity and a small translate on HTML elements; nothing else moves.
 * Under reduced motion no timer runs and every row is simply fully readable.
 */
import { Brain, Cpu } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { AI_MODULES } from "./ai-modules-data";
import { SectionHead } from "./SectionHead";
import { pillFor } from "./tier-gates";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";

const STEP_MS = 1600;

export function AiModulesSection() {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const reduced = usePrefersReducedMotion();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!onScreen || reduced) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), STEP_MS);
    return () => window.clearInterval(timer);
  }, [onScreen, reduced]);

  return (
    <div ref={ref} data-paused={!onScreen}>
      <Reveal>
        <SectionHead
          eyebrow="AI and automation, by module"
          title="What AI does in every module"
          lead="Where a model helps, it proposes and a person decides. Where plain arithmetic or a schedule is enough, it says so and uses no AI."
        />
      </Reveal>

      <ul className="mt-12 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {AI_MODULES.map((area, index) => (
          <li key={area.id} className="min-w-0">
            <Reveal delay={(index % 3) * 70} className="h-full">
              <article className={`landing-acc-${area.acc} flex h-full flex-col rounded-2xl border border-border bg-card p-5 shadow-soft`} aria-labelledby={`ai-mod-${area.id}`}>
                <h3 id={`ai-mod-${area.id}`} className="flex items-center gap-2 font-mono text-xs font-medium uppercase tracking-[0.12em] text-[hsl(var(--acc))]">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--acc))]" />
                  {area.area}
                </h3>
                <ul className="mt-4 grid gap-1.5">
                  {area.lines.map((line, i) => {
                    const pill = pillFor(line.gate);
                    const lit = !reduced && onScreen && tick % area.lines.length === i;
                    return (
                      <li
                        key={line.text}
                        data-lit={lit}
                        className="landing-lit flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm leading-6"
                      >
                        <span
                          aria-hidden
                          className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-[hsl(var(--acc)/0.12)] text-[hsl(var(--acc))]"
                        >
                          {line.kind === "ai" ? <Brain className="h-3 w-3" /> : <Cpu className="h-3 w-3" />}
                        </span>
                        <span className="min-w-0 flex-1 text-foreground/90">
                          {line.text}
                          <span className="ml-2 inline-flex flex-wrap items-center gap-1 align-middle">
                            {line.kind === "rules" && (
                              <span className="rounded border border-border px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                No AI
                              </span>
                            )}
                            {pill && (
                              <span className={cn("rounded px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide", "bg-[hsl(var(--lc1)/0.12)] text-[hsl(var(--lc1))]")}>
                                {pill}
                              </span>
                            )}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </article>
            </Reveal>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        AI runs on your own provider key, and each AI feature has its own switch.
      </p>
    </div>
  );
}
