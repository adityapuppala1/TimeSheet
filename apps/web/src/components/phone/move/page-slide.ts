/**
 * Sliding between the pages of the phone design. The incoming page alone moves, by transform and opacity, so nothing is remounted:
 * scroll, focus and typed text stay, and taps are not held up. The top bar, the bottom menu and the bar with the main button stand still.
 * Not the View Transitions API: react-router offers it only link by link, and it would photograph the loading spinner of a lazy page.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";
import { isApple } from "../../../lib/phone-look";
import { activeTab, barePath, ME } from "../../../lib/phone-nav";
import { calm } from "../../../lib/phone-motion";
import { dropGhost, raiseGhost } from "./ghost";
import { fetchAhead } from "./lazy-page";

/** Where the page comes from: 1 the right, -1 the left, 0 just appears (from one place of the menu to another, or a redirect). */
export function comesFrom(type: string, before: string, now: string): -1 | 0 | 1 {
  if (type === "POP") return -1;
  if (type === "REPLACE") return 0;
  const place = (path: string) => barePath(path).split("/").slice(0, 3).join("/");
  // Deeper into the same part of the app, or to a part from the "Me" and "All pages" lists.
  if (now.startsWith(`${barePath(before)}/`) && before !== "/app") return 1;
  if (activeTab([ME], before) && !activeTab([ME], now)) return 1;
  return place(before) === place(now) ? 1 : 0;
}

/** iPhone: the whole width, 380 ms. Android: a short way with a fade, 250 ms. */
export function slideOf(from: -1 | 1, apple: boolean, width: number) {
  const far = from * (apple ? width : 34);
  return {
    far,
    page: [{ opacity: apple ? 1 : 0, transform: `translateX(${far}px)` }, { opacity: 1, transform: "none" }],
    // The same way back again, so that a bar inside the page does not move.
    still: [{ transform: `translateX(${-far}px)` }, { transform: "none" }],
    timing: apple ? { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" } : { duration: 250, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
  };
}

/** Tabs inside a page change it where it stands; the bottom menu changes it at once. */
const TABS = ".phone-chips, [role=tablist]";

/** The page a tap on this link would lead to, if it is another page of the app. */
export function goesTo(e: MouseEvent, now: string): string | null {
  const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href^='/app']") : null;
  if (!link || link.target || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const to = link.getAttribute("href")!.split(/[?#]/)[0]!;
  return to === now ? null : to;
}

/** Puts up the frame of the next page, sliding where the page itself would. Taken away again if the tap did not lead away. */
function showAtOnce(from: -1 | 0 | 1, before: string): void {
  raiseGhost(from === 0 || calm() ? null : slideOf(from, isApple(), window.innerWidth));
  requestAnimationFrame(() => {
    if (window.location.pathname === before) dropGhost();
  });
}

/**
 * Listens for the taps that change the page. Says whether the next change is left still: after a tap on a menu or tab, or when the browser
 * has already animated it itself.
 */
function useTaps(on: boolean, shown: RefObject<string>): RefObject<boolean> {
  const still = useRef(false);
  useEffect(() => {
    if (!on) return;
    // The finger is down and the tap not yet made: time to start fetching the page's code.
    const down = (e: Event) => {
      const link = e.target instanceof Element ? e.target.closest("a[href^='/app']") : null;
      if (link) fetchAhead(link.getAttribute("href")!.split(/[?#]/)[0]!);
    };
    const click = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const tab = Boolean(target?.closest(TABS));
      const menu = Boolean(target?.closest(".phone-nav"));
      still.current = tab || menu;
      const to = goesTo(e, window.location.pathname);
      if (to && !tab) showAtOnce(menu ? 0 : comesFrom("PUSH", window.location.pathname, to), window.location.pathname);
    };
    // iPhone's swipe from the edge brings its own movement, and says so (Safari 17.4 and later).
    const back = (e: PopStateEvent) => {
      still.current = Boolean((e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
      if (!still.current && window.location.pathname !== shown.current) showAtOnce(-1, shown.current);
    };
    document.addEventListener("pointerdown", down, { capture: true, passive: true });
    document.addEventListener("click", click, { capture: true, passive: true });
    window.addEventListener("popstate", back, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
      window.removeEventListener("popstate", back, true);
      dropGhost();
    };
  }, [on, shown]);
  return still;
}

export function usePageSlide(ref: RefObject<HTMLElement | null>, on: boolean): void {
  const { pathname, hash } = useLocation();
  const type = useNavigationType();
  const last = useRef(pathname);
  const still = useTaps(on, last);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = pathname;
    if (!on || before === pathname) return;
    // How far the frame of this page has already slid: the page goes on from there.
    const gone = dropGhost();
    // The browser puts "back" where it was; every other page starts at its top.
    if (type !== "POP" && !hash) window.scrollTo(0, 0);
    const from = comesFrom(type, before, pathname);
    const skip = still.current;
    still.current = false;
    const page = ref.current;
    if (skip || from === 0 || calm() || !page?.animate) return;
    const slide = slideOf(from, isApple(), page.offsetWidth);
    const moves = [page.animate(slide.page, slide.timing)];
    page.querySelectorAll<HTMLElement>(".phone-foot").forEach((foot) => moves.push(foot.animate(slide.still, slide.timing)));
    if (gone !== null) moves.forEach((m) => (m.currentTime = gone));
  }, [ref, on, pathname, hash, type, still]);
}
