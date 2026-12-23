/**
 * WHAT: the product tour (`#tour`): ONE horizontally swipeable row of tabs, and under it the active
 * screen's copy beside its real screenshot.
 *
 * THE DATA is `TOUR` in Landing.tsx (real captured screens, each claim already on the feature list);
 * this component only lays it out.
 *
 * THE TABS are a real tablist with a roving tabindex: one tab stop, then Arrow / Home / End. They are
 * a single no-wrap row (`overflow-x-auto`, snap) on every width, so twelve-plus tabs never stack into
 * four rows on a phone. When the selection changes by a press or a key, the active tab is scrolled to
 * the middle of the row (never on first paint, which would drag the page down to #tour on load).
 *
 * THE PANEL is ONE keyed child holding both columns. Two siblings sharing a key once made React stack
 * four descriptions against one image; tests/e2e/marketing.spec.ts guards that ("REPLACES its
 * contents"). Do not split the key.
 *
 * AUTO-ADVANCE. Every 6 s the tour moves to the next screen, driven by a thin progress line under the tabs
 * (a CSS animation whose end advances the tour, so the line and the timer are the same thing). It pauses
 * while the pointer is over the tour or focus is inside it, while the tour is off screen or the tab is
 * hidden, and never runs under reduced motion. The first time a visitor picks a tab (click or key) it stops
 * for good: nobody wants a tour that moves after they chose.
 *
 * PARALLAX: the screenshot drifts a few pixels against the scroll via `useParallax` (a CSS variable,
 * one rAF). The hook already refuses reduced motion and coarse pointers; the transform class is also
 * `lg:`-only so a small screen never gets it.
 */
import type { LucideIcon } from "lucide-react";
import { ArrowRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router";
import { useParallax } from "../../../lib/use-parallax";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Reveal } from "../Reveal";
import { ScreenshotFrame } from "../ScreenshotFrame";
import "./landing.css";
import { SectionHead } from "./SectionHead";
import { useOnScreen } from "./use-onscreen";
import { usePrefersReducedMotion } from "../../../lib/use-motion";

export interface TourItem {
  id: string;
  label: string;
  icon: LucideIcon;
  title: string;
  body: string;
  image: string;
}

export function TourSection({ items }: { items: readonly TourItem[] }) {
  const [tourId, setTourId] = useState(items[0].id);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollOk = useRef(false);
  const parallax = useParallax<HTMLDivElement>();
  const onScreen = useOnScreen(parallax);
  const reduced = usePrefersReducedMotion();
  const [picked, setPicked] = useState(false);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const autoplay = !picked && !reduced;
  const active = items.find((t) => t.id === tourId) ?? items[0];

  useEffect(() => {
    if (!scrollOk.current) return;
    const index = items.findIndex((t) => t.id === tourId);
    tabRefs.current[index]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [tourId, items]);

  function select(index: number) {
    scrollOk.current = true;
    setPicked(true);
    setTourId(items[index].id);
  }

  /** The progress line finished: show the next screen. Not a user move, so autoplay carries on. */
  function advance() {
    scrollOk.current = true;
    const index = items.findIndex((t) => t.id === tourId);
    setTourId(items[(index + 1) % items.length].id);
  }

  /** Arrow/Home/End, wrapping at both ends. Selection follows focus: nothing expensive sits behind a tab. */
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = items.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next === null) return;
    event.preventDefault();
    select(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div
      ref={parallax}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
    >
      <Reveal>
        <SectionHead
          eyebrow="Product tour"
          title="See the product, not a slide about it."
          lead={`${items.length} screens, captured from the running application and not mocked up. Swipe the row or use the arrow keys.`}
        />
      </Reveal>

      <div className="relative mt-8">
        <div
          role="tablist"
          aria-label="Product tour"
          aria-orientation="horizontal"
          className="landing-scrollx flex snap-x snap-proximity gap-2 overflow-x-auto px-1 py-1.5 lg:justify-start"
        >
          {items.map((item, index) => {
            const selected = tourId === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                type="button"
                role="tab"
                id={`tour-tab-${item.id}`}
                aria-selected={selected}
                aria-controls="tour-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => select(index)}
                onKeyDown={(event) => onKeyDown(event, index)}
                className={cn(
                  "focus-ring inline-flex shrink-0 snap-center items-center gap-2 whitespace-nowrap rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors duration-200",
                  selected ? "border-primary bg-primary text-primary-foreground shadow-glow" : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground"
                )}
              >
                {/* aria-hidden: tabs are matched by accessible name in tests/e2e/marketing.spec.ts. */}
                <item.icon className="h-4 w-4" aria-hidden />
                {item.label}
              </button>
            );
          })}
        </div>
        {autoplay && (
          <div aria-hidden className="mx-1 mt-1 h-0.5 overflow-hidden rounded-full bg-border">
            <div
              key={tourId}
              data-hold={hover || focus || !onScreen}
              onAnimationEnd={advance}
              className="landing-tour-bar h-full w-full origin-left bg-primary"
            />
          </div>
        )}
        {/* Edge fades say "there is more this way" without a scrollbar. Decorative. */}
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-background to-transparent" />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background to-transparent" />
      </div>

      <div id="tour-panel" role="tabpanel" aria-labelledby={`tour-tab-${active.id}`} className="mt-8">
        <div key={active.id} className="grid gap-8 lg:grid-cols-[1fr_1.35fr] lg:items-center">
          <div className="min-w-0 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-4 motion-safe:duration-500">
            <p className="text-xs font-bold uppercase tracking-wider text-primary">{active.label}</p>
            <h3 className="mt-2 text-xl font-black tracking-tight sm:text-2xl">{active.title}</h3>
            <p className="mt-3 text-sm leading-7 text-muted-foreground">{active.body}</p>
            <Button asChild variant="outline" size="sm" className="mt-5">
              <Link to="/login">
                See it with your data <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </div>
          {/* The parallax transform sits on this wrapper; the arrival animation is on the frame
              inside it, so the two never fight over one `transform`. */}
          <div className="min-w-0 lg:motion-safe:transform-[translate3d(0,calc((var(--parallax,0)-0.5)*-28px),0)]">
            <ScreenshotFrame
              className="motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-500 motion-safe:delay-100 motion-safe:fill-mode-backwards"
              src={active.image}
              alt={`${active.label} — ${active.title}`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
