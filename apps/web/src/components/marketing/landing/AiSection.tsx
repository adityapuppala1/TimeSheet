/**
 * WHAT: the AI trust section (`#ai`) in the approved dark layout: an "Ask AI" demo that works through three
 * steps and types an answer, the nine guard-rail mechanisms, the settings screenshot, and the authority
 * ladder (Observe / Propose / Apply) beside the AI teammates roster.
 *
 * NOTHING WAS CUT. `AI_GUARDRAILS` (Landing.tsx) is the most carefully audited copy on the page (docs/
 * MARKETING_PAGES.md, "The V8 claims"); it is passed in and rendered whole, each answer behind its own
 * press exactly as before, and the two explanatory paragraphs are the existing ones. The ladder is the
 * existing `AuthorityLadder` drawing.
 *
 * THE DEMO IS AN EXAMPLE AND SAYS SO. It shows one question the assistant can really answer: workspace
 * hours by project is the `timesheet_breakdown` read tool in services/ai-chat-tools.ts, which needs the
 * reports permission (hence the footnote). The project names and hours are made up.
 *
 * MOTION. The steps and the typing play once the section is on screen, pause while it is not, and under
 * reduced motion the finished answer is simply there. The caret reuses `.landing-blink` (opacity only).
 * The section is `landing-dark` (see landing.css), so ordinary token utilities resolve to the navy palette.
 */
import type { LucideIcon } from "lucide-react";
import { Bot, Check, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { AuthorityLadder } from "../AuthorityLadder";
import { Reveal } from "../Reveal";
import { ScreenshotFrame } from "../ScreenshotFrame";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

export interface AiGuardrail {
  icon: LucideIcon;
  title: string;
  body: string;
}

const QUESTION = "How many hours did each project get last week?";
const STEPS = ["Reading last week's logged hours", "Grouping them by project", "Checking the figures add up"];
/** 148 + 96 + 68 = 312; Atlas is 148 / 312 = 47%. Example figures. */
const ANSWER = "The team logged 312 hours last week across three projects: Atlas 148 h, Beacon 96 h and Corvid 68 h. Atlas took the largest share, 47%.";
const STEP_MS = 650;
const TYPE_MS = 16;

/** The chat card. Its own component so the per-letter state does not re-render the whole section. */
function AskAiDemo({ active, reduced }: { active: boolean; reduced: boolean }) {
  const [stepsDone, setStepsDone] = useState(reduced ? STEPS.length : 0);
  const [typed, setTyped] = useState(reduced ? ANSWER.length : 0);

  useEffect(() => {
    if (!active || reduced) return;
    let timer = 0;
    if (stepsDone < STEPS.length) timer = window.setTimeout(() => setStepsDone((n) => n + 1), stepsDone === 0 ? 500 : STEP_MS);
    else if (typed < ANSWER.length) timer = window.setTimeout(() => setTyped((n) => n + 1), TYPE_MS);
    return () => window.clearTimeout(timer);
  }, [active, reduced, stepsDone, typed]);

  const finished = typed >= ANSWER.length;
  return (
    <div className="flex flex-col rounded-2xl border border-border bg-card p-5">
      <div className="mb-4 flex items-center gap-2 border-b border-border pb-3.5 font-mono text-xs text-muted-foreground">
        <Bot className="h-4 w-4 text-primary" aria-hidden />
        Ask AI
        <span className="ml-auto rounded-full border border-border px-2 py-0.5 text-[10.5px]">Example</span>
      </div>
      <p className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-secondary px-4 py-2.5 text-sm text-secondary-foreground">{QUESTION}</p>
      <ul className="mt-4 grid gap-1.5 font-mono text-xs text-muted-foreground">
        {STEPS.map((label, i) => (
          <li key={label} className={`flex items-center gap-2 transition-opacity duration-300 ${i < stepsDone || i === stepsDone ? "opacity-100" : "opacity-0"}`}>
            {i < stepsDone ? (
              <Check className="h-3.5 w-3.5 text-primary" aria-hidden />
            ) : (
              <span aria-hidden className="landing-blink h-2 w-2 rounded-full bg-primary" />
            )}
            {label}
          </li>
        ))}
      </ul>
      <p className="mt-4 min-h-[5.5rem] text-sm leading-7" aria-live="off">
        {ANSWER.slice(0, typed)}
        {!finished && <span aria-hidden className="landing-blink ml-px inline-block h-[1.05em] w-0.5 translate-y-[3px] bg-primary" />}
      </p>
      <p className="pt-3 text-xs leading-5 text-muted-foreground">
        An example with made-up figures. Workspace-wide totals need the reports permission; without it Ask AI answers from the asker&apos;s own entries.
      </p>
    </div>
  );
}

export function AiSection({ guardrails }: { /** `AI_GUARDRAILS` from Landing.tsx. */ guardrails: AiGuardrail[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const reduced = usePrefersReducedMotion();

  return (
    <div ref={ref} data-paused={!onScreen}>
      <div aria-hidden className="landing-dark-glow -z-10" />
      <Reveal>
        <SectionHead eyebrow="The AI question" title="Every objection your security team is about to raise" lead="Answered with a mechanism, not a promise." />
      </Reveal>

      <div className="mt-10 grid gap-5 lg:grid-cols-[1.05fr_0.95fr] lg:items-start">
        <Reveal>
          <AskAiDemo active={onScreen} reduced={reduced} />
        </Reveal>
        <Reveal delay={100} className="flex flex-col gap-4">
          <ScreenshotFrame
            src="/product/settings-ai.png"
            alt="Workspace settings, AI tab: provider and model selection, per-capability toggles, monthly budget, and the quality, datasets, prompts and evaluations cards."
          />
          <div>
            <h3 className="text-xl font-black tracking-tight">One screen, every switch, one budget</h3>
            <p className="mt-2 text-sm leading-7 text-muted-foreground">
              This is the whole AI control surface, and it&apos;s Super Admin only. Each capability has its own toggle, the budget ceiling is checked on every
              call, and the quality cards below it tell you whether the AI is actually getting better — parse-failure rate first, because it&apos;s measured
              rather than volunteered.
            </p>
          </div>
        </Reveal>
      </div>

      {/* Nine mechanisms, nine headlines. Each answer is still here in full, behind its own press — the wording
          is the most carefully audited copy on the page and none of it was cut. */}
      <div className="mt-8 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {guardrails.map((item, index) => (
          <Reveal key={item.title} delay={(index % 3) * 40} className="h-full">
            <details className="group h-full rounded-xl border border-border bg-card p-4 transition-colors open:border-primary/40 hover:border-primary/40">
              <summary className="focus-ring flex cursor-pointer list-none items-start gap-3 rounded-md [&::-webkit-details-marker]:hidden">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary transition-colors group-open:bg-primary group-open:text-primary-foreground">
                  <item.icon className="h-5 w-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{item.title}</span>
                <ChevronRight
                  className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-safe:duration-200 group-open:rotate-90 motion-reduce:transition-none"
                  aria-hidden
                />
              </summary>
              <p className="mt-3 text-sm leading-6 text-muted-foreground">{item.body}</p>
            </details>
          </Reveal>
        ))}
      </div>

      <Reveal delay={80} className="mt-8">
        <div className="grid gap-8 rounded-2xl border border-border bg-card p-5 sm:p-7 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-primary">How much AI may do</p>
            <h3 className="mt-2 text-xl font-black tracking-tight">And when you hand work over, you hand it to a name</h3>
            <p className="mt-3 text-sm leading-7 text-muted-foreground">
              A teammate is a named identity on the audit ledger — no seat, no sign-in, no mailbox — assembled from capabilities you already govern above.
              What it may do resolves down a ladder, and reading anything from outside the workspace drops the rest of its run to proposing:
            </p>
            <AuthorityLadder className="mt-5 w-full max-w-md" />
          </div>
          <ScreenshotFrame
            src="/product/agents.png"
            alt="The AI teammates roster: six named teammates, each showing what it may do, its recent runs, and what today cost."
            caption="The roster — each card is the whole truth about one teammate."
          />
        </div>
      </Reveal>
    </div>
  );
}
