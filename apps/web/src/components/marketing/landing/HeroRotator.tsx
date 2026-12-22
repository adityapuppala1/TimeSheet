/**
 * WHAT: the hero headline's second line, which turns through five things the one record covers.
 *
 * ACCESSIBILITY. A line that changes every couple of seconds is a bad thing to read aloud, so the
 * moving words are `aria-hidden` and the heading carries one stable `sr-only` sentence naming all
 * five. A screen reader gets the whole claim once; a sighted visitor gets the motion.
 *
 * MOTION. Only `transform` and `opacity` change, on HTML spans (never SVG). Nothing runs unless the
 * line is on screen and the tab is visible, and under `prefers-reduced-motion` it never turns at
 * all: the first phrase stays, which is a complete sentence on its own.
 *
 * The phrases are the five things the page says are one record: hours, clock-ins, timesheets,
 * tickets and employees. Each maps to a shipped module (timesheets, attendance, approvals, tickets,
 * the People/HR module).
 */
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";

export const HERO_ROTATING_PHRASES = ["every working hour.", "every clock-in.", "every timesheet.", "every ticket.", "every employee."];

const TURN_MS = 2400;

/** Where a phrase sits: in place, just left (up), or waiting below. */
function position(i: number, current: number): string {
  if (i === current) return "translate-y-0 opacity-100";
  const previous = (current + HERO_ROTATING_PHRASES.length - 1) % HERO_ROTATING_PHRASES.length;
  return i === previous ? "-translate-y-full opacity-0" : "translate-y-full opacity-0";
}

export function HeroRotator() {
  const reduced = usePrefersReducedMotion();
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (reduced || !host) return;

    let onScreen = true;
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            onScreen = entry?.isIntersecting ?? true;
          });
    observer?.observe(host);

    const timer = window.setInterval(() => {
      if (!onScreen || document.hidden) return;
      setIndex((current) => (current + 1) % HERO_ROTATING_PHRASES.length);
    }, TURN_MS);

    return () => {
      window.clearInterval(timer);
      observer?.disconnect();
    };
  }, [reduced]);

  return (
    <>
      <span className="sr-only">
        One record for every working hour, clock-in, timesheet, ticket and employee.
      </span>
      <span aria-hidden="true" className="block">
        One record for
        <br />
        {/* A one-cell grid: every phrase occupies the same cell, so the line is as wide as the
            longest and the headline never reflows when the word changes. */}
        <span ref={hostRef} className="inline-grid h-[1.15em] overflow-hidden whitespace-nowrap align-bottom text-primary">
          {HERO_ROTATING_PHRASES.map((phrase, i) => (
            <span
              key={phrase}
              className={`col-start-1 row-start-1 motion-safe:transition-[transform,opacity] motion-safe:duration-700 motion-safe:ease-out ${position(i, index)}`}
            >
              {phrase}
            </span>
          ))}
        </span>
      </span>
    </>
  );
}
