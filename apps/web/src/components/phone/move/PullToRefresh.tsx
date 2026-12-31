/** Pulling down at the very top of a page asks the server again for what the page shows. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { calm } from "../../../lib/phone-motion";
import { runInBackground } from "../../../lib/run-in-background";
import { HR_SALARY_KEY } from "../../../services/hr-salary-api";
import { GlobeSign } from "./GlobeSign";

/** Not the pages of pay: every answer of theirs is recorded as an opening. */
export const pulledAgain = ({ queryKey }: { queryKey: readonly unknown[] }) => !HR_SALARY_KEY.every((part, i) => queryKey[i] === part);

const FAR = 64;
/** Where a finger does something else. */
const OWN_GESTURE = "[role=dialog], [role=alertdialog], [role=listbox], [role=menu], [role=tablist], [draggable=true], .touch-none, canvas, input[type=range], [data-no-pull], .leaflet-container";
const FIELD = "textarea, select, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button])";

/** Only from the very top, with nothing open above the page, no field in use, and not from inside something that scrolls by itself. */
export function mayPull(target: EventTarget | null): boolean {
  if (window.scrollY > 0 || !(target instanceof Element) || target.closest(OWN_GESTURE)) return false;
  if (document.activeElement?.matches(FIELD) || document.querySelector(":is([role=dialog], [role=alertdialog])[data-state=open]")) return false;
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
  }
  return true;
}

export function PullToRefresh() {
  const client = useQueryClient();
  const mark = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  // The globe is fetched with the first pull, not with every page.
  const [begun, setBegun] = useState(false);
  useEffect(() => {
    if (busy) return;
    let start: { x: number; y: number } | null = null;
    let pulled = 0;
    const show = (px: number) => {
      pulled = px;
      if (!mark.current) return;
      mark.current.style.opacity = String(Math.min(1, px / FAR));
      mark.current.style.transform = `translateY(${px}px) rotate(${calm() ? 0 : px * 4}deg)`;
    };
    // A page of pay is not loaded again, so it cannot be pulled either: "Up to date" would not be true.
    const payOpen = () => client.getQueryCache().findAll({ type: "active", predicate: (q) => !pulledAgain(q) }).length > 0;
    const down = (e: TouchEvent) => {
      start = e.touches.length === 1 && mayPull(e.target) && !payOpen() ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null;
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const x = Math.abs(e.touches[0]!.clientX - start.x);
      const y = e.touches[0]!.clientY - start.y;
      if (pulled === 0 && (y < 0 || x > Math.max(12, y))) start = null;
      else if (y > 12) {
        setBegun(true);
        show(Math.min(FAR + 16, (y - 12) * 0.45));
      }
    };
    const up = () => {
      const enough = pulled >= FAR;
      start = null;
      if (!enough) return show(0);
      setBusy(true);
      setSaid("Loading again");
      const least = new Promise((done) => setTimeout(done, 500));
      runInBackground(
        Promise.allSettled([client.refetchQueries({ type: "active", predicate: pulledAgain }), least]).then(() => {
          setBusy(false);
          setSaid("Up to date");
          show(0);
        })
      );
    };
    const cancel = () => {
      start = null;
      show(0);
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", cancel);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", cancel);
    };
  }, [busy, client]);
  return (
    <>
      <div ref={mark} aria-hidden="true" className="phone-pull" style={{ opacity: 0 }}>
        {begun && <GlobeSign turning={busy} />}
      </div>
      <span role="status" className="sr-only">{said}</span>
    </>
  );
}
