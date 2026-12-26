/**
 * WHAT: the AI trust section (`#ai`), approved dark layout: "AI that shows its work", an Ask AI demo beside a budget meter (example figures) and four small cards, then the guard-rail grid. It was an "Ask AI" demo that works through three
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
import { PLAN_TIER_LIMITS } from "@timesheet/shared";
import { Bot, Calculator, Check, ChevronDown, ChevronRight, Eye, Gauge, Hourglass, KeyRound, ListChecks, Power, ShieldCheck, UserCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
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
      {finished && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          Read from
          <span className="rounded-md border border-border px-1.5 py-0.5 font-mono text-[10.5px] text-primary">Timesheets · last week</span>
        </p>
      )}
      <p className="pt-3 text-xs leading-5 text-muted-foreground">
        An example with made-up figures. Workspace-wide totals need the reports permission; without it Ask AI answers from the asker&apos;s own entries.
      </p>
    </div>
  );
}

/** Spend shares by capability, in percent of the ceiling. Names are real capabilities (ai-capability.registry.ts:
 *  ask_ai, triage, writing_assistant) plus the AI teammates; the figures are an EXAMPLE and say so. */
const BUDGET_ROWS = [
  { label: "Ask AI", pct: 30, color: "hsl(var(--lc1))" },
  { label: "Ticket triage", pct: 18, color: "hsl(var(--lc3))" },
  { label: "Writing assistant", pct: 10, color: "hsl(var(--lc4))" },
  { label: "AI teammates", pct: 6, color: "hsl(var(--lc5))" }
];
/** The Team plan's hard ceiling, the same figure the security section prints. */
const CEILING = PLAN_TIER_LIMITS.TEAM.aiMonthlyBudgetCeilingUsd;
const USED_PCT = BUDGET_ROWS.reduce((n, r) => n + r.pct, 0);
const dollars = (pct: number) => `$${Math.round((CEILING * pct) / 100)}`;

/** 48 ticks coloured by spend share, placed with trig so no SVG node is transformed. */
function TickMeter() {
  const ends: number[] = [];
  let acc = 0;
  for (const r of BUDGET_ROWS) {
    acc += r.pct;
    ends.push(acc);
  }
  const ticks = Array.from({ length: 48 }, (_, i) => {
    const pct = ((i + 0.5) / 48) * 100;
    const k = ends.findIndex((e) => pct < e);
    const a = (i * 7.5 * Math.PI) / 180;
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    return { i, color: k < 0 ? "hsl(var(--muted-foreground) / 0.3)" : BUDGET_ROWS[k]!.color, x1: 22 + sin * 19, y1: 22 - cos * 19, x2: 22 + sin * 13, y2: 22 - cos * 13 };
  });
  return (
    <svg viewBox="0 0 44 44" className="h-12 w-12 shrink-0" aria-hidden>
      {ticks.map((t) => (
        <line key={t.i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} stroke={t.color} strokeWidth="1.6" strokeLinecap="round" />
      ))}
      <text x="22" y="25.5" textAnchor="middle" fontSize="9" fontWeight="600" fill="hsl(var(--foreground))" fontFamily="ui-monospace, monospace">
        {USED_PCT}
      </text>
    </svg>
  );
}

function BudgetCard({ active, reduced }: { active: boolean; reduced: boolean }) {
  const [open, setOpen] = useState(reduced);
  const seen = useRef(false);
  useEffect(() => {
    if (!active || seen.current) return;
    const timer = window.setTimeout(() => {
      seen.current = true;
      setOpen(true);
    }, reduced ? 0 : 700);
    return () => window.clearTimeout(timer);
  }, [active, reduced]);
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="focus-ring flex w-full items-center gap-3 p-4 text-left">
        <TickMeter />
        <span className="min-w-0 flex-1">
          <b className="block text-[15px] font-semibold">{USED_PCT}% of AI budget used</b>
          <small className="font-mono text-xs text-muted-foreground">
            {dollars(USED_PCT)} of ${CEILING} this month
          </small>
        </span>
        <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground">Example</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-300 ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      <div className={`grid transition-[grid-template-rows] duration-500 motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
        <div className="overflow-hidden">
          <div className="mx-3.5 mb-3.5 rounded-xl border border-border bg-background px-3.5 py-1.5">
            {BUDGET_ROWS.map((row) => (
              <div key={row.label} className="grid grid-cols-[10px_1fr_56px_40px] items-center gap-2.5 border-b border-border py-2 text-[13.5px] last:border-0 sm:grid-cols-[10px_1fr_70px_44px]">
                <i className="h-2 w-2 rounded-full" style={{ background: row.color }} />
                <span className="min-w-0 truncate">{row.label}</span>
                <span className="h-1 overflow-hidden rounded-full bg-border">
                  <s
                    className="block h-full w-full origin-left rounded-full transition-transform duration-1000 motion-reduce:transition-none"
                    style={{ background: row.color, transform: `scaleX(${open ? row.pct / BUDGET_ROWS[0]!.pct : 0})` }}
                  />
                </span>
                <span className="text-right font-mono text-xs text-muted-foreground">{dollars(row.pct)}</span>
              </div>
            ))}
          </div>
          <p className="flex justify-between px-[18px] pb-4 font-mono text-xs text-muted-foreground">
            <span>Remaining</span>
            <span>{dollars(100 - USED_PCT)}</span>
          </p>
        </div>
      </div>
    </div>
  );
}

/** Four short promises, each a line of an `AI_GUARDRAILS` answer or of the teammate paragraph below. */
const SMALL_CARDS = [
  { icon: KeyRound, title: "Your key", body: "Anthropic, OpenAI and more, on your own key, encrypted at rest." },
  { icon: ShieldCheck, title: "Fenced teammates", body: "No seat, no sign-in, no mailbox." },
  { icon: Gauge, title: "Hard limits", body: "A flow can never do more than its most restricted step." },
  { icon: Power, title: "Off means off", body: "Flip nothing on and the app never calls out to any model." }
];

/* ------------------------------------------------------------------ authority ladder */

/**
 * Observe -> Propose -> (a named person approves) -> Apply. The rungs are the ladder in
 * services/flow-authority.service.ts (SUGGEST < AUTO_APPLY < AUTONOMOUS) as the product words them:
 *   Propose  - anything above SUGGEST writes through `AiProposal` (flow-authority.service.ts header, rule 3);
 *              each row is accepted or rejected by a person (ai-proposal.controller.ts `/:id/decisions`,
 *              the accepting user is `actorId`, and `ai_proposal.created` is audited, e.g. at L392).
 *   Apply    - the accepted rows are written and sit on the same audit ledger.
 *   The dashed drop - reading outside text drops the rest of a run to Propose (header rule 2).
 * The glow walks the three rungs in turn: opacity only, paused off screen, still under reduced motion.
 */
const LADDER_STEPS = [
  { icon: Eye, name: "Observe", body: "Reads your records and reports. Changes nothing." },
  { icon: ListChecks, name: "Propose", body: "Writes a proposal: one reviewable row for each change." },
  { icon: ShieldCheck, name: "Apply", body: "Accepted rows are written and logged on the same audit ledger." }
];

/** Three short facts under the ladder; the code behind each is named in the comment above it. */
const LADDER_FACTS = [
  {
    icon: Hourglass,
    // email-intake.service.ts:553 - below the admin's confidenceThreshold a ticket is flagged `needsReview`, not auto-assigned.
    title: "Low confidence waits",
    body: "An emailed ticket the model is unsure about is flagged for a person instead of being assigned automatically."
  },
  {
    icon: Calculator,
    // ai-proposal.controller.ts:365 /rebalance and :406 /schedule-adjust: "reaches no model ... works with AI switched off entirely".
    title: "Some of it is only arithmetic",
    body: "Rebalancing a project's bookings and fixing schedule conflicts never reach a model, and work with AI switched off."
  },
  {
    icon: Gauge,
    // ai-capability.registry.ts:151 project_risk_narrative, :510 attendance_insights, :524 attendance_weekly_summary:
    // "computed ... it only words them"; workers/project-risk.worker.ts header: the score is arithmetic and always succeeds.
    title: "Code counts, the model words",
    body: "Risk scores and attendance figures are computed in code. The model only puts them into sentences."
  }
];

function LadderStrip() {
  return (
    <div className="rounded-2xl border border-border bg-card p-5 sm:p-7">
      <p className="text-xs font-bold uppercase tracking-wider text-primary">How much AI may do</p>
      <h3 className="mt-2 text-xl font-black tracking-tight">Observe, propose, then a named person approves</h3>
      <ol className="mt-5 grid gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch">
        {LADDER_STEPS.map((step, i) => (
          <li key={step.name} className="contents">
            {i > 0 && (
              <div className="flex items-center justify-center md:px-1" aria-hidden={i !== 2}>
                {i === 2 ? (
                  <span className="landing-ladder-gate inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary">
                    <UserCheck className="h-4 w-4" aria-hidden />
                    A named person approves
                  </span>
                ) : (
                  <span className="h-4 w-px bg-border md:h-px md:w-6" />
                )}
              </div>
            )}
            <div className="relative overflow-hidden rounded-xl border border-border bg-background p-4">
              <i aria-hidden className="landing-ladder-lit pointer-events-none absolute inset-0 rounded-xl border-2 border-primary" style={{ ["--t" as string]: `${i * 3}s` }} />
              <step.icon className="h-5 w-5 text-primary" aria-hidden />
              <h4 className="mt-2 text-[15px] font-semibold">{step.name}</h4>
              <p className="mt-1 text-[13.5px] leading-6 text-muted-foreground">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        Reading text that came from outside the workspace drops the rest of a run back to Propose, whatever it was set to.
      </p>
      <ul className="mt-5 grid gap-3 border-t border-border pt-5 sm:grid-cols-3">
        {LADDER_FACTS.map((fact) => (
          <li key={fact.title} className="flex gap-3">
            <fact.icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
            <div>
              <h4 className="text-sm font-semibold">{fact.title}</h4>
              <p className="mt-0.5 text-[13.5px] leading-6 text-muted-foreground">{fact.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ Ask AI for admins */

/**
 * The admin tools of services/ai-chat-admin-tools.ts that this card names, each with the gate the code
 * puts on it (`access`): SUPER = `{ superAdminOnly: true }` (L32), else a permission. Only tools that exist:
 * ai_spend L56, ai_quality L83, audit_log L252 (audit:view), sla_and_escalations L432 (reports:view),
 * sso_and_auth L453, service_health L188, project_health L529 (reports:view).
 * `canUseTool` (ai-chat-guardrails.ts:66) is the one predicate, so a person only sees tools they may use.
 */
const SUPER_ADMIN = "Super admin";
const ADMIN_TOOLS = [
  { tool: "ai_spend", label: "AI spend", gate: SUPER_ADMIN },
  { tool: "ai_quality", label: "AI answer quality", gate: SUPER_ADMIN },
  { tool: "audit_log", label: "Audit log", gate: "Audit view permission" },
  { tool: "sla_and_escalations", label: "SLA breaches", gate: "Reports view permission" },
  { tool: "sso_and_auth", label: "SSO and sign-in", gate: SUPER_ADMIN },
  { tool: "service_health", label: "Service health", gate: SUPER_ADMIN },
  { tool: "project_health", label: "Project health", gate: "Reports view permission" }
];
const ADMIN_QUESTIONS = [
  { q: "What is AI costing us this month?", tool: "ai_spend" },
  { q: "Who changed what in the last week?", tool: "audit_log" },
  { q: "Is SSO switched on?", tool: "sso_and_auth" },
  { q: "Which projects are at risk, and why?", tool: "project_health" }
];
const ADMIN_ROTATE_MS = 3800;

function AdminAskCard({ active, reduced }: { active: boolean; reduced: boolean }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!active || reduced) return;
    const timer = window.setTimeout(() => setAt((n) => (n + 1) % ADMIN_QUESTIONS.length), ADMIN_ROTATE_MS);
    return () => window.clearTimeout(timer);
  }, [active, reduced, at]);
  const current = ADMIN_QUESTIONS[at] ?? ADMIN_QUESTIONS[0]!;
  const gate = ADMIN_TOOLS.find((t) => t.tool === current.tool)?.gate;

  return (
    <div className="grid gap-6 rounded-2xl border border-border bg-card p-5 sm:p-7 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-primary">Ask AI for admins</p>
        <h3 className="mt-2 text-xl font-black tracking-tight">Ask about the workspace itself</h3>
        <p className="mt-3 text-sm leading-7 text-muted-foreground">
          The same Ask AI box reads spend, answer quality, the audit log, SLA breaches, SSO and service health. Each tool carries the role the page behind it already needs, and a
          person only gets the tools they may use.
        </p>
        <div className="mt-4 rounded-xl border border-border bg-background p-4">
          <div className="mb-3 flex items-center gap-2 font-mono text-xs text-muted-foreground">
            <Bot className="h-4 w-4 text-primary" aria-hidden />
            Ask AI
            <span className="ml-auto rounded-full border border-border px-2 py-0.5 text-[10.5px]">Example</span>
          </div>
          <div key={at} className="min-h-[3.75rem] motion-safe:animate-in motion-safe:fade-in motion-safe:duration-500">
            <p className="ml-auto w-fit max-w-[90%] rounded-xl rounded-br-sm bg-secondary px-3.5 py-2 text-sm text-secondary-foreground">{current.q}</p>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              reads <span className="text-primary">{current.tool}</span>
              {gate && <> · {gate}</>}
            </p>
          </div>
        </div>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {ADMIN_TOOLS.map((t) => (
          <li
            key={t.tool}
            className={`rounded-xl border px-3.5 py-2.5 transition-colors duration-300 ${t.tool === current.tool ? "border-primary bg-primary/10" : "border-border bg-background"}`}
          >
            <b className="block text-sm font-semibold">{t.label}</b>
            <small className="text-xs text-muted-foreground">{t.gate}</small>
          </li>
        ))}
      </ul>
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
        <SectionHead
          eyebrow="AI you can check"
          title="AI that shows its work."
          lead="Ask AI answers from your workspace's own records. Every run lands on the audit ledger, and the spend stays under a ceiling."
        />
      </Reveal>

      <div className="mt-10 grid gap-5 lg:grid-cols-[1.15fr_0.85fr] lg:items-start">
        <Reveal className="min-w-0">
          <AskAiDemo active={onScreen} reduced={reduced} />
        </Reveal>
        <Reveal delay={100} className="flex min-w-0 flex-col gap-3.5">
          <BudgetCard active={onScreen} reduced={reduced} />
          <div className="grid gap-3.5 sm:grid-cols-2">
            {SMALL_CARDS.map((card) => (
              <div key={card.title} className="rounded-2xl border border-border bg-card p-4 transition-colors hover:border-primary">
                <card.icon className="h-5 w-5 text-primary" aria-hidden />
                <h3 className="mb-0.5 mt-2 text-[15px] font-semibold">{card.title}</h3>
                <p className="text-[13.5px] leading-6 text-muted-foreground">{card.body}</p>
              </div>
            ))}
          </div>
        </Reveal>
      </div>

      <Reveal className="mt-8">
        <LadderStrip />
      </Reveal>
      <Reveal className="mt-5">
        <AdminAskCard active={onScreen} reduced={reduced} />
      </Reveal>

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
            <p className="text-xs font-bold uppercase tracking-wider text-primary">AI teammates</p>
            <h3 className="mt-2 text-xl font-black tracking-tight">And when you hand work over, you hand it to a name</h3>
            <p className="mt-3 text-sm leading-7 text-muted-foreground">
              A teammate is a named identity on the audit ledger — no seat, no sign-in, no mailbox — assembled from capabilities you already govern above, and held to the
              ladder above.
            </p>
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
