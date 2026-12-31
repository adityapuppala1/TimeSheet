/** The iPhone menu bar gets smaller while the page is scrolled down, and comes back on the way up. */
import { useEffect, useState } from "react";

export function useShrunk(on: boolean, path: string): boolean {
  const [small, setSmall] = useState(false);
  useEffect(() => {
    setSmall(false);
    if (!on) return;
    let last = window.scrollY;
    let frame = 0;
    const read = () => {
      frame = 0;
      const y = window.scrollY;
      if (y <= 48) setSmall(false);
      else if (Math.abs(y - last) < 6) return;
      else setSmall(y > last);
      last = y;
    };
    // Read once a frame, however often the browser says it scrolled.
    const soon = () => {
      frame ||= requestAnimationFrame(read);
    };
    window.addEventListener("scroll", soon, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon);
    };
  }, [on, path]);
  return small;
}
