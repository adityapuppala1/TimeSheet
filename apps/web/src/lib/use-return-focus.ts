/**
 * Where focus goes when a dialog closes. Radix returns it to a <DialogTrigger> only; every dialog here that is opened
 * from a plain button with controlled `open` state used to drop focus on <body> (a keyboard user lost their place).
 *
 * This remembers what opened the dialog, when it mounts: what has the focus, or, when nothing has (the button was disabled
 * while something loaded, or the browser gives buttons no focus), what was pressed or focused last. An item of a menu stands
 * for the button of that menu. On close focus goes to the first of these that takes it:
 *   1. what opened the dialog
 *   2. in the smallest part of the page around it that is still there, and then in the next one outside: what was near it, the nearest first, before it rather than after it
 *      (the opener can be gone, like "Save" after saving); then anything; then that part itself, where it can have the focus
 *   3. the same for the dialog this one was opened from, when that is closed as well
 * A caller's own `onCloseAutoFocus` decides first. If it leaves the focus nowhere, this goes on as above.
 */
import { useCallback, useEffect, useState } from "react";

type CloseFocusHandler = ((event: Event) => void) | undefined;

const FOCUSABLE = "a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex='-1'])";
/** On each side of the opener. */
const NEIGHBOURS = 15;

interface Place {
  opener: HTMLElement;
  near: HTMLElement[];
  /** From the inside out, as far as the dialog or the page's main part. */
  around: Element[];
  /** Of the dialog that this one was opened from. */
  outer: Place | null;
}
/** Of the dialogs that are open now, the last one on top. */
const open: Place[] = [];

let last: HTMLElement | null = null;
if (typeof document !== "undefined") {
  const remember = (event: Event) => {
    const found = event.target instanceof Element ? event.target.closest<HTMLElement>(FOCUSABLE) : null;
    // Now, not later: a menu is gone by the time its dialog is there.
    if (found) last = lasting(found);
  };
  // Before anything else sees them: a click opens the dialog.
  document.addEventListener("focusin", remember, true);
  document.addEventListener("click", remember, true);
}

/** An item goes with its menu. */
function lasting(el: HTMLElement): HTMLElement {
  const menu = el.closest("[role=menu]");
  const button = menu && document.getElementById(menu.getAttribute("aria-labelledby") ?? "");
  return button ?? el;
}

function whereNow(): Place | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  const from = active instanceof HTMLElement && active !== document.body ? active : last;
  const outer = open.at(-1) ?? null;
  if (!from?.isConnected) return outer;
  const opener = lasting(from);
  const scope = opener.closest("[role=dialog], [role=alertdialog], main") ?? document.body;
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const at = all.indexOf(opener);
  const near = at === -1 ? [] : [...all.slice(Math.max(at - NEIGHBOURS, 0), at).reverse(), ...all.slice(at + 1, at + 1 + NEIGHBOURS)];
  const around: Element[] = [];
  for (let el = opener.parentElement; el && el !== document.body; el = el.parentElement) {
    around.push(el);
    if (el === scope) break;
  }
  return { opener, near, around, outer };
}

/** What is disabled or not shown does not take it. */
function takes(el: HTMLElement): boolean {
  if (!el.isConnected || el.closest("[hidden], [inert]")) return false;
  el.focus();
  return document.activeElement === el;
}
function goTo(place: Place): boolean {
  if (takes(place.opener)) return true;
  for (const part of place.around) {
    if (!part.isConnected) continue;
    if (place.near.some((el) => part.contains(el) && takes(el)) || [...part.querySelectorAll<HTMLElement>(FOCUSABLE)].some(takes) || (part instanceof HTMLElement && takes(part))) return true;
  }
  return place.outer !== null && goTo(place.outer);
}

export function useReturnFocus(own: CloseFocusHandler): (event: Event) => void {
  const [place] = useState(whereNow);
  useEffect(() => {
    if (!place) return;
    open.push(place);
    return () => {
      open.splice(open.lastIndexOf(place), 1);
    };
  }, [place]);
  return useCallback(
    (event: Event) => {
      own?.(event);
      if (event.defaultPrevented) return;
      const now = document.activeElement;
      // Somewhere else already: by the caller, by a dialog that opened meanwhile, or by a page that came instead of the one with the opener.
      if ((own || !place?.opener.isConnected) && now && now !== document.body) return;
      if (place && goTo(place)) event.preventDefault();
    },
    [own, place]
  );
}
