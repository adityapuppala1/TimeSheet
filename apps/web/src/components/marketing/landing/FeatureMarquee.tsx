/**
 * WHAT: the slow row of capability chips under the proof strip.
 *
 * The chips are NOT written here. `Landing.tsx` passes in the titles and icons of its own `FEATURES`
 * array (the same data the capability grid renders), so every chip names a feature that is on this
 * page and, through the page's own audit rule, in the code.
 *
 * MOTION: one `transform` animation on one element (see `.landing-marquee-track`). It pauses while
 * hovered, while the row is off screen (the IntersectionObserver below sets `data-paused`), and in a
 * background tab. Under `prefers-reduced-motion` the CSS drops the animation, hides the duplicated
 * second copy and lets the row scroll by hand. The duplicate copy exists only so the loop is
 * seamless, so it is `aria-hidden` and screen readers read each chip once.
 */
import { useEffect, useRef } from "react";
import type { ComponentType } from "react";
import "./landing.css";

export interface MarqueeItem {
  label: string;
  icon: ComponentType<{ className?: string }>;
}

export function FeatureMarquee({ items }: { items: MarqueeItem[] }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === "undefined") return;
    let onScreen = true;
    const apply = () => {
      host.dataset.paused = String(!onScreen || document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      apply();
    });
    observer.observe(host);
    document.addEventListener("visibilitychange", apply);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", apply);
    };
  }, []);

  const chips = (hidden: boolean) =>
    items.map(({ label, icon: Icon }) => (
      <li
        key={`${hidden ? "b" : "a"}-${label}`}
        className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-card px-3.5 text-sm font-medium"
      >
        <Icon className="h-4 w-4 text-primary" aria-hidden />
        {label}
      </li>
    ));

  return (
    <div
      ref={hostRef}
      data-paused="false"
      aria-label="Some of what ships today"
      role="region"
      className="landing-marquee overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_12%,black_88%,transparent)]"
    >
      <ul className="landing-marquee-track list-none">
        {chips(false)}
        {/* The second copy makes the loop seamless; it is decoration, so assistive tech skips it. */}
        <li aria-hidden className="landing-marquee-dup contents">
          <ul className="contents list-none">{chips(true)}</ul>
        </li>
      </ul>
    </div>
  );
}
