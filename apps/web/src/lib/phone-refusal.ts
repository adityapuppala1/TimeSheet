/**
 * On a phone the buttons of a long page stand at the foot of the screen, and what the page answers ("3 things to fill in", "The offer was
 * changed by somebody else") may be far above. After such a button is pressed, the first refusal that appears is brought into view. One place
 * for every page: no page has to remember it.
 */
import { useEffect } from "react";
import { buzz } from "./phone-motion";

const PRESSED = ".phone-foot :is(button, a), [data-phone-sheet] button, [data-phone-page] button[type='submit']";
const ALERT = "[data-phone-page] [role='alert']";
/** An answer later than this is no longer the answer to that press. */
const WAIT_MS = 15_000;

/** Seen means: on the screen, and not under the head, the foot or a sheet. */
function seen(alert: Element): boolean {
  const box = alert.getBoundingClientRect();
  const at = document.elementFromPoint(box.left + Math.min(box.width / 2, 40), box.top + box.height / 2);
  return at !== null && (alert.contains(at) || at.contains(alert));
}

const written = (alert: Element) => (alert.textContent ?? "").trim() !== "";

/** Watches the page until the returned function is called. */
export function showRefusals(): () => void {
  let until = 0;
  let before = new Map<Element, string | null>();
  let last: Element | null = null;
  let frame = 0;

  const show = (alert: Element) => {
    until = 0;
    last = alert;
    buzz("attention");
    if (seen(alert)) return;
    const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    alert.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  };
  const look = () => {
    frame = 0;
    if (Date.now() > until) return;
    // A form that went to its first wrong field itself has shown it.
    if (document.activeElement?.matches("[data-phone-page] [aria-invalid='true']")) {
      until = 0;
      return;
    }
    const alert = [...document.querySelectorAll(ALERT)].find((a) => written(a) && before.get(a) !== a.textContent);
    if (alert) show(alert);
  };
  const watch = new MutationObserver(() => {
    if (Date.now() <= until && !frame) frame = requestAnimationFrame(look);
  });
  const onPress = (e: Event) => {
    if (!(e.target instanceof Element) || !e.target.closest(PRESSED)) return;
    until = Date.now() + WAIT_MS;
    before = new Map([...document.querySelectorAll(ALERT)].map((a) => [a, a.textContent]));
    // The same refusal twice changes nothing on the page, but it is an answer all the same.
    const again = last;
    const press = until;
    if (again)
      setTimeout(() => {
        const covered = document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']");
        if (until === press && !covered && again.isConnected && written(again)) show(again);
      }, 400);
  };
  /** Whoever goes on typing is not pulled away. */
  const onType = () => {
    until = 0;
  };

  document.addEventListener("click", onPress, true);
  document.addEventListener("input", onType, true);
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => {
    document.removeEventListener("click", onPress, true);
    document.removeEventListener("input", onType, true);
    watch.disconnect();
    cancelAnimationFrame(frame);
  };
}

export function useRefusalsInView(phone: boolean): void {
  useEffect(() => (phone ? showRefusals() : undefined), [phone]);
}
