/**
 * "Is anybody looking at this?" for the landing page's animated visuals.
 *
 * True only while the element intersects the viewport AND the tab is visible. Components put the
 * result on a `data-paused` attribute (CSS in landing.css pauses every animation under it) and use
 * it to gate timers, so nothing runs for a section the reader has scrolled past. A browser without
 * IntersectionObserver reports `true` (the old, always-playing behaviour) rather than a frozen page.
 */
import { useEffect, useState, type RefObject } from "react";

export function useOnScreen(ref: RefObject<Element | null>, threshold = 0): boolean {
  const [intersecting, setIntersecting] = useState(true);
  const [tabVisible, setTabVisible] = useState(() => typeof document === "undefined" || !document.hidden);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setIntersecting(entry?.isIntersecting ?? true), { threshold });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, threshold]);

  useEffect(() => {
    const onChange = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  return intersecting && tabVisible;
}
