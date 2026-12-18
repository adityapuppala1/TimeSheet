/** Pure logic behind the HRMS UI kit (components/people/ui). */
import type { CSSProperties } from "react";
import { staggerStyle } from "./use-motion";

/**
 * The number a stat tile may roll up to, or null when it must be printed as it is: masked values
 * (rolling digits would leak the magnitude), text, fractions and negatives.
 */
export function countUpTarget(value: unknown, masked: boolean): number | null {
  if (masked || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/** className + style for the nth item of a staggered list. Spread onto the item itself. */
export function revealProps(index: number, className?: string) {
  return { className: className ? `${className} stagger-in` : "stagger-in", style: staggerStyle(index) as CSSProperties };
}

type TabBox = Pick<HTMLElement, "offsetLeft" | "offsetTop" | "offsetWidth" | "offsetHeight">;

/** CSS variables that place the sliding indicator under `tab`, or null when there is nothing to measure. */
export function tabIndicatorVars(tab: TabBox | null): Record<string, string> | null {
  if (!tab || tab.offsetWidth === 0) return null;
  return {
    "--hr-tab-x": `${tab.offsetLeft}px`,
    "--hr-tab-y": `${tab.offsetTop}px`,
    "--hr-tab-w": `${tab.offsetWidth}px`,
    "--hr-tab-h": `${tab.offsetHeight}px`
  };
}

export type StepState = "done" | "current" | "upcoming";

/** The state of step `index` when `current` is the active step. A `current` past the end marks all done; below 0, none. Pure. */
export function stepState(index: number, current: number): StepState {
  if (index < current) return "done";
  return index === current ? "current" : "upcoming";
}
