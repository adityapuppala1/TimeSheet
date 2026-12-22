/**
 * WHAT: "Write it once. Everyone reads the same thing." (`#core`): things that arrive on the left,
 * one record in the middle, everything that reads that record on the right, joined by beams with a
 * pulse travelling along them, and the nodes lighting in turn.
 *
 * WHY THIS AND NOT `ProductLoop.tsx`. ProductLoop draws a lifecycle (plan, tickets, hours, approval,
 * proof, round again); this section's claim is different - one row, many readers - and the old
 * "Problem" section already stated it as two lists around a card. This is that same content
 * (`ONE_RECORD` in Landing.tsx, passed in) drawn as the diagram it was describing. The sphere in the
 * section above already shows the five areas orbiting, so a second ring would repeat it.
 * ProductLoop stays unmounted.
 *
 * The record's field values are demo data and say so. The beams are measured from the real node
 * positions (so they follow the layout at any width) and only exist from the `lg` breakpoint up; below
 * it the three columns stack and there is nothing to connect. Motion: the pulse moves a stroke dash
 * offset on SVG paths (never a transform), the lit node is a border swap. Both stop off screen, in a
 * background tab, and under reduced motion (which shows the still diagram).
 */
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

export interface RecordNode {
  label: string;
  icon: ComponentType<{ className?: string }>;
}

interface Beam {
  d: string;
  delay: number;
}

const FIELDS: Array<[string, string]> = [
  ["project", "Atlas migration"],
  ["ticket", "ENG-312"],
  ["hours", "3.5 h"],
  ["clock", "09:02 - 17:40"],
  ["status", "approved"]
];

const LG_QUERY = "(min-width: 1024px)";

function NodeCard({ node, lit, dataKey }: { node: RecordNode; lit: boolean; dataKey: string }) {
  const Icon = node.icon;
  return (
    <div
      data-node={dataKey}
      className={cn(
        "relative z-10 flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-[14.5px] font-medium transition-[border-color,box-shadow] duration-300",
        lit ? "border-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.14)]" : "border-border"
      )}
    >
      <Icon className={cn("h-[17px] w-[17px] shrink-0 transition-colors duration-300", lit ? "text-primary" : "text-muted-foreground")} />
      {node.label}
    </div>
  );
}

export function OneRecord({ sources, readers }: { sources: RecordNode[]; readers: RecordNode[] }) {
  const reduced = usePrefersReducedMotion();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const coreRef = useRef<HTMLDivElement | null>(null);
  const live = useOnScreen(hostRef);
  const [beams, setBeams] = useState<Beam[]>([]);
  const [lit, setLit] = useState(-1);
  const total = sources.length + readers.length;

  const measure = useCallback(() => {
    const host = hostRef.current;
    const core = coreRef.current;
    if (!host || !core || typeof window.matchMedia !== "function" || !window.matchMedia(LG_QUERY).matches) {
      setBeams([]);
      return;
    }
    const box = host.getBoundingClientRect();
    const c = core.getBoundingClientRect();
    const cy = c.top + c.height / 2 - box.top;
    const next: Beam[] = [];
    host.querySelectorAll<HTMLElement>("[data-node^='src-']").forEach((node, i) => {
      const r = node.getBoundingClientRect();
      const x1 = r.right - box.left;
      const y1 = r.top + r.height / 2 - box.top;
      const x2 = c.left - box.left;
      const m = (x1 + x2) / 2;
      next.push({ d: `M${x1} ${y1} C${m} ${y1} ${m} ${cy} ${x2} ${cy}`, delay: i * 0.5 });
    });
    host.querySelectorAll<HTMLElement>("[data-node^='dst-']").forEach((node, i) => {
      const r = node.getBoundingClientRect();
      const x2 = r.left - box.left;
      const y2 = r.top + r.height / 2 - box.top;
      const x1 = c.right - box.left;
      const m = (x1 + x2) / 2;
      next.push({ d: `M${x1} ${cy} C${m} ${cy} ${m} ${y2} ${x2} ${y2}`, delay: 1.4 + i * 0.4 });
    });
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

  // Light the nodes in turn: five sources, then the five readers.
  useEffect(() => {
    if (reduced || !live) return;
    const timer = setInterval(() => setLit((current) => (current + 1) % total), 750);
    return () => clearInterval(timer);
  }, [reduced, live, total]);

  return (
    <div>
      <Reveal>
        <SectionHead
          eyebrow="How it works"
          title="Write it once. Everyone reads the same thing."
          lead="An hour logged against a ticket is the same row the manager approves, the SLA timer watches, the budget burns down and the client's attestation PDF signs."
        />
      </Reveal>

      <Reveal delay={100} className="mt-12">
        <div
          ref={hostRef}
          data-paused={!live}
          className="relative grid items-center gap-4 lg:grid-cols-[1fr_17rem_1fr] lg:gap-24"
        >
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

          <div className="grid gap-3">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground lg:sr-only">What arrives</p>
            {sources.map((node, i) => (
              <NodeCard key={node.label} node={node} dataKey={`src-${i}`} lit={lit === i} />
            ))}
          </div>

          <ArrowDown aria-hidden className="mx-auto h-5 w-5 text-primary/60 lg:hidden" />

          <div
            ref={coreRef}
            className="landing-dark relative z-10 rounded-2xl border border-border p-6 shadow-glow"
            aria-label="One record, shown with demo data"
          >
            <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-[0.12em] text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
              The record
            </span>
            <h3 className="mb-4 mt-2 text-2xl font-semibold tracking-tight">TS-4821</h3>
            {FIELDS.map(([key, value]) => (
              <div key={key} className="flex justify-between border-t border-dashed border-border py-2 font-mono text-[12.5px] text-muted-foreground">
                <span>{key}</span>
                <b className={cn("font-medium", key === "status" ? "text-success" : "text-foreground")}>{value}</b>
              </div>
            ))}
            <p className="mt-3 text-[11px] text-muted-foreground">Demo data</p>
          </div>

          <ArrowDown aria-hidden className="mx-auto h-5 w-5 text-primary/60 lg:hidden" />

          <div className="grid gap-3">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground lg:sr-only">What reads it</p>
            {readers.map((node, i) => (
              <NodeCard key={node.label} node={node} dataKey={`dst-${i}`} lit={lit === sources.length + i} />
            ))}
          </div>
        </div>
        <p className="mx-auto mt-8 max-w-xl text-center text-sm leading-6 text-muted-foreground">
          Nothing is copied between systems, so there is nothing to reconcile and nothing to disagree about.
        </p>
      </Reveal>
    </div>
  );
}
