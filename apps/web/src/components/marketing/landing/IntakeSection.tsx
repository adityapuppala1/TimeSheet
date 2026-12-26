/**
 * WHAT: "Reported anywhere, routed right" (`#intake`): the places a report can come from, the AI triage
 * step, and what the ticket arrives with (an assignee and a running SLA clock), drawn as a pipeline with
 * beams between the stages.
 *
 * EVERY STAGE IS CHECKED AGAINST CODE; only sources that really create tickets are shown.
 *  - Email: `workers/inbound-email.worker.ts` polls the configured mailbox and hands each message to
 *    `email-intake.service.ts#processInboundEmail`, which classifies text and image attachments.
 *  - Slack, Microsoft Teams, Google Chat: webhook receivers (`controllers/chat-webhook.controller.ts`, one
 *    per platform, lines 63, 157, 196) into `chat-intake.service.ts#processInboundChatMessage`.
 *  - Telegram: `workers/chat-telegram.worker.ts` polls the Bot API into the same function.
 *  - Triage: `classifyTicket` (email) and `classifyChatMessage` (chat) return type, priority and module
 *    (email-intake.service.ts:525, chat-intake.service.ts:108). Below the admin's confidence threshold the
 *    ticket is flagged `needsReview` and is NOT auto-assigned (chat-intake.service.ts:159); an outside
 *    message's confidence is capped (`EXTERNAL_INTAKE_CONFIDENCE_CEILING`, ai.service.ts:81). With AI off
 *    the ticket is still created, with defaults (chat-intake.service.ts:123-125).
 *  - Assignee and SLA: the module's default assignee is assigned and notified, and `dueAt` is set from
 *    the priority and the ticket SLA settings (`computeTicketDueDate`, chat-intake.service.ts:154); the
 *    ticket SLA sweep then escalates a breach.
 *  - NOT SHOWN: duplicate detection. It runs from the new-ticket form (`ai.controller.ts:151`), not inside
 *    email or chat intake, so the pipeline does not claim it.
 *
 * Plan pills for the chat sources are derived from `PLAN_TIER_LIMITS.allowedChatPlatforms` (tier-gates.ts).
 * The marks are the in-tree likenesses in `ui/connector-marks.tsx`.
 *
 * MOTION. Beams use the documented `landing-beam-flow` stroke-dashoffset exception, and a stage lights in
 * turn. Both pause off screen (`data-paused`); reduced motion keeps the beams still and lights nothing.
 * Below `lg` the stages simply stack, with arrows.
 */
import { ArrowDown, Brain, Clock, Mail, ShieldCheck, UserCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { CHAT_PLATFORM_MARKS, ImapMark } from "../../ui/connector-marks";
import { Reveal } from "../Reveal";
import { SectionHead } from "./SectionHead";
import { chatPillFor } from "./tier-gates";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";

interface Source {
  name: string;
  detail: string;
  Mark: ComponentType<{ className?: string }>;
  pill?: string;
}

/** Only sources that create tickets (see the header). Order is the order on the page. */
const SOURCES: Source[] = [
  { name: "Email", detail: "A mailbox the admin connects", Mark: ImapMark },
  { name: "Slack", detail: "A message in a channel", Mark: CHAT_PLATFORM_MARKS.SLACK, pill: chatPillFor("SLACK") },
  { name: "Microsoft Teams", detail: "A message in a channel", Mark: CHAT_PLATFORM_MARKS.MICROSOFT_TEAMS, pill: chatPillFor("MICROSOFT_TEAMS") },
  { name: "Google Chat", detail: "A message in a space", Mark: CHAT_PLATFORM_MARKS.GOOGLE_CHAT, pill: chatPillFor("GOOGLE_CHAT") },
  { name: "Telegram", detail: "A message to your bot", Mark: CHAT_PLATFORM_MARKS.TELEGRAM, pill: chatPillFor("TELEGRAM") }
];

const TRIAGE = ["Type", "Priority", "Module"];
const STAGES = SOURCES.length + 2;
const LG_QUERY = "(min-width: 1024px)";

interface Beam {
  d: string;
  delay: number;
}

export function IntakeSection() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onScreen = useOnScreen(hostRef);
  const reduced = usePrefersReducedMotion();
  const [beams, setBeams] = useState<Beam[]>([]);
  const [lit, setLit] = useState(-1);

  const measure = useCallback(() => {
    const host = hostRef.current;
    if (!host || typeof window.matchMedia !== "function" || !window.matchMedia(LG_QUERY).matches) {
      setBeams([]);
      return;
    }
    const box = host.getBoundingClientRect();
    const mid = (el: Element | null, side: "left" | "right") => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: (side === "left" ? r.left : r.right) - box.left, y: r.top + r.height / 2 - box.top };
    };
    const triageIn = mid(host.querySelector("[data-node='triage']"), "left");
    const triageOut = mid(host.querySelector("[data-node='triage']"), "right");
    const out = mid(host.querySelector("[data-node='out']"), "left");
    const next: Beam[] = [];
    if (triageIn) {
      host.querySelectorAll("[data-node^='src-']").forEach((node, i) => {
        const a = mid(node, "right");
        if (!a) return;
        const m = (a.x + triageIn.x) / 2;
        next.push({ d: `M${a.x} ${a.y} C${m} ${a.y} ${m} ${triageIn.y} ${triageIn.x} ${triageIn.y}`, delay: i * 0.35 });
      });
    }
    if (triageOut && out) {
      const m = (triageOut.x + out.x) / 2;
      next.push({ d: `M${triageOut.x} ${triageOut.y} C${m} ${triageOut.y} ${m} ${out.y} ${out.x} ${out.y}`, delay: 1.6 });
    }
    setBeams(next);
  }, []);

  useLayoutEffect(() => {
    measure();
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => {
    if (reduced || !onScreen) return;
    const timer = window.setInterval(() => setLit((current) => (current + 1) % STAGES), 900);
    return () => window.clearInterval(timer);
  }, [reduced, onScreen]);

  const ring = (on: boolean) => (on ? "border-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.14)]" : "border-border");

  return (
    <div>
      <Reveal>
        <SectionHead
          eyebrow="Intake"
          title="Reported anywhere, routed right"
          lead="A bug report can start in a mailbox or a chat channel. TimeSphere reads it, classifies it, and hands it to someone with the clock already running."
        />
      </Reveal>

      <Reveal delay={90} className="mt-12">
        <div ref={hostRef} data-paused={!onScreen} className="relative grid items-center gap-4 lg:grid-cols-[1fr_1.05fr_1fr] lg:gap-24">
          <svg aria-hidden className="pointer-events-none absolute inset-0 z-0 hidden h-full w-full lg:block">
            {beams.map((beam, i) => (
              <g key={i} fill="none">
                <path d={beam.d} stroke="hsl(var(--border))" strokeWidth="1.5" />
                <path
                  d={beam.d}
                  className="landing-beam-flow"
                  stroke="hsl(var(--primary))"
                  strokeWidth="2"
                  strokeLinecap="round"
                  style={{ animationDelay: `${beam.delay}s` }}
                />
              </g>
            ))}
          </svg>

          <div>
            <p className="font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">1 · A report arrives</p>
            <ul className="mt-3 grid gap-2.5">
              {SOURCES.map((source, i) => (
                <li
                  key={source.name}
                  data-node={`src-${i}`}
                  className={cn("relative z-10 flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 transition-[border-color,box-shadow] duration-300", ring(lit === i))}
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
                    <source.Mark className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{source.name}</span>
                    <span className="block text-xs text-muted-foreground">{source.detail}</span>
                  </span>
                  {source.pill && (
                    <span className="shrink-0 rounded bg-[hsl(var(--lc1)/0.12)] px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide text-[hsl(var(--lc1))]">{source.pill}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <ArrowDown aria-hidden className="mx-auto h-5 w-5 text-primary/60 lg:hidden" />

          <div data-node="triage" className={cn("relative z-10 rounded-2xl border bg-card p-5 shadow-soft transition-[border-color,box-shadow] duration-300", ring(lit === SOURCES.length))}>
            <p className="font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">2 · AI triage</p>
            <h3 className="mt-2 flex items-center gap-2 text-base font-semibold">
              <Brain className="h-4 w-4 text-primary" aria-hidden /> Reads it and sets three fields
            </h3>
            <ul className="mt-3 flex flex-wrap gap-2">
              {TRIAGE.map((field) => (
                <li key={field} className="rounded-md border border-border bg-background px-2.5 py-1 font-mono text-xs">
                  {field}
                </li>
              ))}
            </ul>
            <p className="mt-3 flex items-start gap-2 text-[13px] leading-6 text-muted-foreground">
              <ShieldCheck className="mt-1 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              Not sure enough? The ticket is flagged for a person to review and is not auto-assigned. With AI off, it still arrives, with defaults.
            </p>
            <p className="mt-2 flex items-start gap-2 text-[13px] leading-6 text-muted-foreground">
              <Mail className="mt-1 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              Email is read with its image attachments.
            </p>
          </div>

          <ArrowDown aria-hidden className="mx-auto h-5 w-5 text-primary/60 lg:hidden" />

          <div data-node="out" className={cn("relative z-10 rounded-2xl border bg-card p-5 shadow-soft transition-[border-color,box-shadow] duration-300", ring(lit === SOURCES.length + 1))}>
            <p className="font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">3 · It lands owned</p>
            <ul className="mt-3 grid gap-3">
              <li className="flex items-start gap-3">
                <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                <span className="text-sm">
                  <b className="font-semibold">An assignee.</b> <span className="text-muted-foreground">The module's default assignee is assigned and told.</span>
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                <span className="text-sm">
                  <b className="font-semibold">An SLA clock.</b>{" "}
                  <span className="text-muted-foreground">A due date from the priority, and the SLA sweep escalates a breach.</span>
                </span>
              </li>
            </ul>
          </div>
        </div>
      </Reveal>
    </div>
  );
}
