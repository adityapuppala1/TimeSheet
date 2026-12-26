/**
 * WHAT: the interactive globe beside the hero text, the row of site chips under it, and the three
 * floating cards that drift with the pointer.
 *
 * DEMO DATA, SAID OUT LOUD. The sites, head counts, times and card contents are illustrative: they
 * show what a workspace with several sites looks like, and describe no customer (this page has none
 * to cite - see docs/MARKETING_PAGES.md). The caption under the globe says "Demo data", and the
 * canvas label says the same to a screen reader.
 *
 * The drawing is `globe-engine.ts`, driven by `lib/render-loop.ts`. This component only builds the
 * DOM, mirrors the engine's selection into the chip row, and moves the cards.
 *
 * CARD PARALLAX moves three elements by `transform` on pointer movement, coalesced to one write per
 * frame, only for a fine pointer and only when motion is allowed. It is skipped entirely on touch.
 */
import { CalendarCheck, MapPin, UsersRound, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { createGlobe, DEMO_SITES, type GlobeHandle } from "./globe-engine";

/** Demo content. `depth` is how far (px) the card travels across the full pointer range. */
const CARDS: Array<{ icon: LucideIcon; title: string; detail: string; depth: number; position: string }> = [
  { icon: MapPin, title: "Clocked in", detail: "09:02 · Office HQ", depth: 26, position: "left-[-6%] top-[16%]" },
  { icon: CalendarCheck, title: "Week approved", detail: "38.5 h", depth: -34, position: "right-[-4%] top-[58%]" },
  { icon: UsersRound, title: "Onboarding", detail: "6 of 6 documents", depth: 18, position: "bottom-[5%] left-[4%]" }
];

export function HeroGlobe({ className }: { className?: string }) {
  const reduced = usePrefersReducedMotion();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipNameRef = useRef<HTMLSpanElement | null>(null);
  const tipDetailRef = useRef<HTMLSpanElement | null>(null);
  const tipBarRef = useRef<HTMLSpanElement | null>(null);
  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const globeRef = useRef<GlobeHandle | null>(null);
  const [selected, setSelected] = useState(-1);

  // The scene. Re-created if the reduced-motion preference flips, because that decides whether a
  // render loop exists at all.
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = tipRef.current;
    const name = tipNameRef.current;
    const detail = tipDetailRef.current;
    const bar = tipBarRef.current;
    if (!canvas || !root || !name || !detail || !bar) return;
    const globe = createGlobe({ canvas, tooltip: { root, name, detail, bar }, reduced, onSelect: setSelected });
    globeRef.current = globe;
    return () => {
      globe?.destroy();
      globeRef.current = null;
    };
  }, [reduced]);

  // Pause the CSS halo while the stage is off screen or the tab is hidden (see landing.css).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof IntersectionObserver === "undefined") return;
    let onScreen = true;
    const apply = () => {
      stage.dataset.paused = String(!onScreen || document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      apply();
    });
    observer.observe(stage);
    document.addEventListener("visibilitychange", apply);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", apply);
    };
  }, []);

  // The cards drift against the pointer, over the whole hero, for a fine pointer only.
  useEffect(() => {
    if (reduced || typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: fine)").matches) return;
    const hero = stageRef.current?.closest("section");
    if (!hero) return;
    let frame = 0;
    let px = 0;
    let py = 0;
    const apply = () => {
      frame = 0;
      cardRefs.current.forEach((card, i) => {
        if (card) card.style.transform = `translate3d(${px * CARDS[i].depth}px, ${py * CARDS[i].depth}px, 0)`;
      });
    };
    const onMove = (e: PointerEvent) => {
      px = e.clientX / window.innerWidth - 0.5;
      py = e.clientY / window.innerHeight - 0.5;
      if (frame === 0) frame = requestAnimationFrame(apply);
    };
    hero.addEventListener("pointermove", onMove);
    return () => {
      hero.removeEventListener("pointermove", onMove);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [reduced]);

  return (
    <div className={className}>
      <div ref={stageRef} data-paused="false" className="relative ml-auto aspect-square w-full max-w-[580px]">
        <div aria-hidden className="absolute inset-[4%] rounded-full bg-[radial-gradient(circle,transparent_60%,hsl(var(--primary)/0.22)_64%,transparent_72%)] blur-[10px]" />
        <div aria-hidden className="landing-halo-ring absolute inset-[1%] rounded-full border border-foreground/10" />
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Interactive globe showing six demo sites. Drag to rotate it, or use the site buttons below. Demo data, not customers."
          className="absolute inset-0 h-full w-full cursor-grab touch-pan-y active:cursor-grabbing"
        />
        <div
          ref={tipRef}
          aria-hidden
          style={{ opacity: 0 }}
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[140%] whitespace-nowrap rounded-lg bg-foreground px-2.5 py-1.5 text-xs font-semibold text-background shadow-xl transition-opacity duration-200"
        >
          <span ref={tipNameRef} />
          <span ref={tipDetailRef} className="block font-mono text-[11px] font-medium opacity-70" />
          <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-background/25">
            <span ref={tipBarRef} className="block h-full origin-left rounded-full bg-primary" />
          </span>
        </div>

        {CARDS.map((card, i) => (
          <div
            key={card.title}
            ref={(el) => {
              cardRefs.current[i] = el;
            }}
            aria-hidden
            className={cn(
              "pointer-events-none absolute hidden items-center gap-2.5 rounded-xl border border-border bg-card/85 px-3 py-2.5 shadow-xl backdrop-blur-md will-change-transform md:flex motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out",
              card.position
            )}
          >
            <span className="grid h-[30px] w-[30px] place-items-center rounded-lg bg-primary/15 text-primary">
              <card.icon className="h-4 w-4" aria-hidden />
            </span>
            <span>
              <b className="block text-[13.5px] leading-tight">{card.title}</b>
              <small className="font-mono text-[11px] text-muted-foreground">{card.detail}</small>
            </span>
          </div>
        ))}

        <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted-foreground sm:text-[11px] sm:tracking-[0.08em]">
          Drag to rotate · hover or tap a site · demo data
        </span>
      </div>

      <div role="group" aria-label="Demo sites" className="mt-4 ml-auto flex max-w-[580px] flex-wrap justify-center gap-1.5">
        {DEMO_SITES.map((site, i) => (
          <button
            key={site.name}
            type="button"
            aria-pressed={selected === i}
            onClick={() => globeRef.current?.focus(i)}
            onMouseEnter={() => globeRef.current?.setHover(i)}
            onMouseLeave={() => globeRef.current?.setHover(-1)}
            className={cn(
              "focus-ring inline-flex h-[30px] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-[border-color,background-color,color] hover:border-primary motion-safe:transition-transform motion-safe:hover:-translate-y-0.5",
              selected === i ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card/70 text-foreground/80"
            )}
          >
            {site.name}
            <b className={cn("font-mono text-[11px] font-medium", selected === i ? "text-primary-foreground" : "text-primary")}>{site.clockedIn}</b>
          </button>
        ))}
      </div>
    </div>
  );
}
