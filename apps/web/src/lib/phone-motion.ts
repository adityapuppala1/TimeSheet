/**
 * Movement and vibration of the phone design: the one place that asks whether they are wanted.
 *
 * Vibration is the browser's own (`navigator.vibrate`): Android has it, iPhones do not offer it to web pages, and there it does nothing.
 * The choice belongs to the phone in the hand, not to the person, so it is kept in this browser.
 */
const KEY = "timesphere.phone.vibration";

/** Milliseconds on, off, on. One meaning each; never for scrolling, typing or reading. */
const PATTERN = { done: [12], approved: [12, 60, 20], attention: [30, 70, 30], held: [24] } as const;
export type Buzz = keyof typeof PATTERN;

/** The person asked their phone or computer for less movement. */
export const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const canVibrate = (): boolean => typeof navigator.vibrate === "function";

export function vibrationOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setVibration(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // Storage is closed (private window): the choice holds until the page is left.
  }
}

/** Only in the phone design, and only after something really happened. */
export function buzz(kind: Buzz): void {
  if (!document.documentElement.dataset.look || !canVibrate() || !vibrationOn()) return;
  navigator.vibrate([...PATTERN[kind]]);
}
