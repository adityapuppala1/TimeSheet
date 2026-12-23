/**
 * WHAT: "Plugs into the tools you already run." (`#connect`): the shipped-connector count, six family
 * cards, and an orbit: a dark hub carrying the TimeSphere globe-clock, two rings, and every connector as
 * a rounded tile with its own mark. The active family is full strength with a label; the rest dim.
 *
 * EVERYTHING IS DERIVED from `components/marketing/connectors.ts` (the one list the stat band also
 * counts), so the number, the tiles and the captions cannot disagree. The marks are the in-tree
 * likenesses in `ui/connector-marks.tsx` / `ui/provider-marks.tsx`; no letter tiles, no customer logos.
 *
 * MOTION. The active family advances every 2.4 s while the section is on screen, the tab is visible, no
 * card is hovered/focused and motion is allowed; hover or focus on a family card selects it. Nothing
 * rotates and nothing animates but opacity, and under reduced motion the first family just stays lit.
 *
 * PHONE: the orbit sits under the cards and scales with its box (tiles shrink, percent positions).
 */
import { Bot, CreditCard, GitBranch, KeyRound, Mail, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { CONNECTORS, CONNECTOR_COUNT, type ConnectorGroup } from "../connectors";
import { CONNECTOR_FAMILIES } from "../ConnectorConstellation";
import { Reveal } from "../Reveal";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

/** Icon per family. */
const FAMILY_ICON = { identity: KeyRound, chat: MessageSquare, code: GitBranch, mail: Mail, ai: Bot, billing: CreditCard } as const;

/** Each connector's place on the two rings: alternating inner (31%) and outer (43%) radius, evenly spread. */
const TILES = CONNECTORS.map((connector, i) => {
  const angle = (i / CONNECTORS.length) * Math.PI * 2 - Math.PI / 2;
  const r = i % 2 ? 43 : 31;
  return { connector, x: 50 + Math.cos(angle) * r, y: 50 + Math.sin(angle) * r };
});

/** The TimeSphere globe-clock, drawn from primitives (static; no transform on SVG nodes). */
function GlobeClock({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2" />
      <ellipse cx="16" cy="16" rx="6" ry="13" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".6" />
      <path d="M3 16h26" stroke="currentColor" strokeWidth="1.6" opacity=".6" />
      <path d="M16 16V8.5M16 16l5 3" stroke="hsl(184 74% 52%)" strokeWidth="2.4" strokeLinecap="round" fill="none" />
    </svg>
  );
}

const CYCLE_MS = 2400;

const familyText = (f: (typeof CONNECTOR_FAMILIES)[number]): string => f.label + ": " + f.members.map((m) => m.name).join(", ");
const RING_LABEL = `${CONNECTOR_COUNT} connectors on two rings around TimeSphere: ${CONNECTOR_FAMILIES.map(familyText).join("; ")}`;

/** The family after `current`, wrapping round. */
function nextGroup(current: ConnectorGroup): ConnectorGroup {
  const at = CONNECTOR_FAMILIES.findIndex((f) => f.group === current);
  return CONNECTOR_FAMILIES[(at + 1) % CONNECTOR_FAMILIES.length]!.group;
}

export function ConnectSection() {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const reduced = usePrefersReducedMotion();
  const [active, setActive] = useState<ConnectorGroup>(CONNECTOR_FAMILIES[0]!.group);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (!onScreen || reduced || held) return;
    const timer = window.setInterval(() => setActive(nextGroup), CYCLE_MS);
    return () => window.clearInterval(timer);
  }, [onScreen, reduced, held]);

  const pick = (group: ConnectorGroup) => {
    setHeld(true);
    setActive(group);
  };

  return (
    <div ref={ref} data-paused={!onScreen} className="grid items-center gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-14">
      <Reveal className="min-w-0">
        <SectionHead
          align="left"
          eyebrow="Connectors"
          title="Plugs into the tools you already run."
          lead="Sign in with your directory, take reports from chat and email, hear from CI, and run AI on your own key."
        />
        <div className="mt-6 flex items-center gap-4">
          <span className="text-5xl font-black tracking-tight text-primary sm:text-6xl">{CONNECTOR_COUNT}</span>
          <span className="text-sm text-muted-foreground">
            shipped connectors.
            <br />
            Each one has a real settings page.
          </span>
        </div>
        <ul className="mt-6 grid gap-2.5 sm:grid-cols-2" onMouseLeave={() => setHeld(false)} onBlur={() => setHeld(false)}>
          {CONNECTOR_FAMILIES.map((family) => {
            const Icon = FAMILY_ICON[family.group];
            const on = family.group === active;
            return (
              <li key={family.group} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={on}
                  onMouseEnter={() => pick(family.group)}
                  onFocus={() => pick(family.group)}
                  className={`focus-ring grid h-full w-full grid-cols-[2rem_1fr] items-center gap-2.5 rounded-xl border bg-card p-3.5 text-left transition-colors ${on ? "border-primary" : "border-border hover:border-primary"}`}
                >
                  <span
                    className={`grid h-8 w-8 place-items-center rounded-lg transition-colors ${on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{family.label}</span>
                    <span className="block text-xs leading-snug text-muted-foreground">{family.members.map((m) => m.name).join(", ")}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Reveal>
      <Reveal delay={120} className="min-w-0">
        <div
          className="relative mx-auto aspect-square w-full max-w-[540px]"
          role="img"
          aria-label={RING_LABEL}
        >
          <div aria-hidden className="absolute inset-[19%] rounded-full border border-border" />
          <div aria-hidden className="absolute inset-[7%] rounded-full border border-dashed border-border" />
          <div className="absolute left-1/2 top-1/2 z-[3] grid h-[76px] w-[76px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full landing-hub text-white shadow-[0_0_0_8px_hsl(var(--primary)/0.1)] sm:h-[104px] sm:w-[104px]">
            <GlobeClock className="h-9 w-9 sm:h-[46px] sm:w-[46px]" />
          </div>
          {TILES.map(({ connector, x, y }) => {
            const hl = connector.group === active;
            return (
              <div
                key={connector.name}
                aria-hidden
                style={{ left: `${x}%`, top: `${y}%` }}
                className={`absolute z-[3] grid h-10 w-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl border bg-card shadow-soft transition-opacity duration-300 sm:h-14 sm:w-14 ${
                  hl ? "border-primary opacity-100 ring-4 ring-primary/15" : "border-border opacity-40"
                }`}
              >
                <connector.Mark className="h-5 w-5 sm:h-7 sm:w-7" />
                <span
                  className={`pointer-events-none absolute top-[calc(100%+4px)] z-10 whitespace-nowrap rounded bg-card/90 px-1 text-[10px] font-medium text-muted-foreground transition-opacity duration-300 sm:text-[11px] ${hl ? "opacity-100" : "opacity-0"}`}
                >
                  {connector.name}
                </span>
              </div>
            );
          })}
        </div>
      </Reveal>
    </div>
  );
}
