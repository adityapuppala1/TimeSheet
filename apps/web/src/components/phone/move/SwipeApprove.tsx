/**
 * Swipe a waiting row to the right to approve it: the same handler as its Approve button, for the places where that is one tap. The buttons
 * stay, so a keyboard and a screen reader lose nothing. Up and down stays the browser's own scrolling (touch-action: pan-y), and the left
 * edge is left to iPhone's swipe back.
 */
import { Check } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";

const EDGE = 24;
const SHARE = 0.4;

/** What a finger that has moved by dx, dy is doing: nothing yet, swiping, or something else (scrolling, or going left). */
export function reading(dx: number, dy: number): "wait" | "swipe" | "other" {
  if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return "wait";
  return dx > 0 && dx > Math.abs(dy) * 1.5 ? "swipe" : "other";
}

export const farEnough = (dx: number, width: number): boolean => width > 0 && dx >= width * SHARE;

interface Grip {
  id: number;
  x: number;
  y: number;
  on: boolean;
  /** Read once, when the swipe is recognised. */
  width: number;
}

function place(el: HTMLElement, state: "" | "drag" | "sent", px: number, armed = false) {
  if (state) el.dataset.swiping = state;
  else delete el.dataset.swiping;
  el.toggleAttribute("data-armed", armed);
  el.style.transform = px ? `translateX(${px}px)` : "";
}

/** `approve`: absent where a row cannot be approved in one tap. `busy`: a decision is on its way. */
export function useSwipeApprove(approve: (() => void) | undefined, busy: boolean) {
  const frame = usePhoneFrame();
  const grip = useRef<Grip | null>(null);
  const row = useRef<HTMLElement | null>(null);
  const [sent, setSent] = useState(false);

  // An approved row leaves the list by itself. One that is still here a moment after the answer was refused: it comes back.
  useEffect(() => {
    if (!sent || busy) return;
    const back = setTimeout(() => {
      if (row.current) place(row.current, "", 0);
      setSent(false);
    }, 1500);
    return () => clearTimeout(back);
  }, [sent, busy]);

  if (!frame || !approve) return { swipe: {}, tag: null };

  const end = (e: PointerEvent<HTMLElement>) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    grip.current = null;
    if (!g.on) return;
    const el = e.currentTarget;
    if (e.type !== "pointerup" || busy || !farEnough(e.clientX - g.x, g.width)) return place(el, "", 0);
    row.current = el;
    place(el, "sent", g.width);
    setSent(true);
    approve();
  };

  const swipe = {
    "data-swipe": "",
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      const free = e.pointerType !== "mouse" && e.isPrimary && e.clientX >= EDGE && !busy && !sent;
      grip.current = free ? { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, width: 0 } : null;
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const g = grip.current;
      if (!g || g.id !== e.pointerId) return;
      const dx = e.clientX - g.x;
      if (!g.on) {
        const what = reading(dx, e.clientY - g.y);
        if (what === "other") grip.current = null;
        if (what !== "swipe") return;
        g.on = true;
        g.width = e.currentTarget.offsetWidth;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      place(e.currentTarget, "drag", Math.max(0, dx), farEnough(dx, g.width));
    },
    onPointerUp: end,
    onPointerCancel: end
  };

  const tag = (
    <span aria-hidden="true" className="phone-swipe-tag">
      <Check />
      Approve
    </span>
  );
  return { swipe, tag };
}
