/**
 * WHAT: the space of a page in the phone frame: a new page comes in from the side it lies on, and pulling down at the top loads it again.
 * One element whatever the frame is, so that turning a tablet does not start the page anew.
 */
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";
import { activeTab, barePath, ME } from "../../lib/phone-nav";
import { runInBackground } from "../../lib/run-in-background";
import { HR_SALARY_KEY } from "../../services/hr-salary-api";

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;

/** Where the page comes from: 1 the right, -1 the left, 0 just appears (from one place of the menu to another). */
export function comesFrom(type: string, before: string, now: string): -1 | 0 | 1 {
  if (type === "POP") return -1;
  const place = (path: string) => barePath(path).split("/").slice(0, 3).join("/");
  // Deeper into the same part of the app, or to a part from the "Me" and "All pages" lists.
  if (now.startsWith(`${barePath(before)}/`) && before !== "/app") return 1;
  if (activeTab([ME], before) && !activeTab([ME], now)) return 1;
  return place(before) === place(now) ? 1 : 0;
}

function usePageMotion(ref: RefObject<HTMLElement | null>, on: boolean): void {
  const { pathname, hash } = useLocation();
  const type = useNavigationType();
  const last = useRef(pathname);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = pathname;
    if (!on || before === pathname) return;
    // The browser puts "back" where it was; every other page starts at its top.
    if (type !== "POP" && !hash) window.scrollTo(0, 0);
    if (calm()) return;
    const from = comesFrom(type, before, pathname);
    ref.current?.animate?.([{ opacity: 0, transform: `translateX(${from * 28}px)` }, { opacity: 1, transform: "none" }], { duration: from === 0 ? 160 : 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  }, [ref, on, pathname, hash, type]);
}

/** Not the pages of pay: every answer of theirs is recorded as an opening. */
export const pulledAgain = ({ queryKey }: { queryKey: readonly unknown[] }) => !HR_SALARY_KEY.every((part, i) => queryKey[i] === part);

const FAR = 64;
/** Not from inside something with a scroll or a gesture of its own. */
function mayPull(target: EventTarget | null): boolean {
  if (window.scrollY > 0 || !(target instanceof Element) || target.closest("[role=dialog], [role=alertdialog], [role=listbox], [role=menu], [draggable=true], .touch-none, canvas, input[type=range], [data-no-pull], [role=tablist], .leaflet-container")) return false;
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
  }
  return true;
}

function PullToRefresh() {
  const client = useQueryClient();
  const mark = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (busy) return;
    let start: { x: number; y: number } | null = null;
    let pulled = 0;
    const show = (px: number) => {
      pulled = px;
      if (!mark.current) return;
      mark.current.style.opacity = String(Math.min(1, px / FAR));
      mark.current.style.transform = `translateY(${px}px) rotate(${px * 4}deg)`;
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
      else if (y > 12) show(Math.min(FAR + 16, (y - 12) * 0.45));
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
        <RefreshCw className={busy ? "size-5 motion-safe:animate-spin" : "size-5"} />
      </div>
      <span role="status" className="sr-only">{said}</span>
    </>
  );
}

export function PhonePage({ phone, pull, className, children }: Readonly<{ phone: boolean; pull: boolean; className: string; children: ReactNode }>) {
  const ref = useRef<HTMLDivElement>(null);
  usePageMotion(ref, phone);
  return (
    <>
      {phone && pull && <PullToRefresh />}
      <div ref={ref} data-phone-page={phone ? "" : undefined} className={className}>
        {children}
      </div>
    </>
  );
}
