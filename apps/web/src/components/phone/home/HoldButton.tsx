/**
 * WHAT: the button that punches. Held for 0.6 s it fills and does it; a tap, Enter or a screen reader's press asks first. The fill takes
 * transform only, and a moved, cancelled or right-clicked press does nothing.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { buzz, calm } from "../../../lib/phone-motion";
import { Button } from "../../ui/button";

const HOLD_MS = 600;
/** A finger that moves this far is scrolling, not holding. */
const SLIP = 12;
const ASK_MS = 5000;

export function HoldButton({ children, icon, disabled, onConfirm }: Readonly<{ /** "Hold to punch in" */ children: string; icon: ReactNode; disabled?: boolean; onConfirm: () => void }>) {
  const [holding, setHolding] = useState(false);
  const [asking, setAsking] = useState(false);
  const timer = useRef(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  /** The press that is going on has done its work, or was given up: its click means nothing. */
  const spent = useRef(false);

  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
    setHolding(false);
  };
  const confirm = () => {
    setAsking(false);
    onConfirm();
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!holding) return;
    window.addEventListener("scroll", cancel, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", cancel, { capture: true });
  }, [holding]);
  useEffect(() => {
    if (!asking) return;
    const id = window.setTimeout(() => setAsking(false), ASK_MS);
    return () => window.clearTimeout(id);
  }, [asking]);

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || disabled) return;
    spent.current = false;
    start.current = { x: e.clientX, y: e.clientY };
    setHolding(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      spent.current = true;
      cancel();
      buzz("held");
      confirm();
    }, HOLD_MS);
  };
  const giveUp = () => {
    if (!start.current) return;
    spent.current = true;
    cancel();
  };
  const move = (e: PointerEvent) => {
    const from = start.current;
    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLIP) giveUp();
  };
  const click = (e: MouseEvent) => {
    // Enter and screen readers click with no count of presses, and are never the tail of a hold.
    if (spent.current && e.detail !== 0) return;
    if (asking) confirm();
    else setAsking(true);
  };
  const keys = (e: KeyboardEvent) => {
    // A key that stays down must not answer its own question.
    if (e.repeat) e.preventDefault();
  };
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    // A finger held still raises the menu by itself before the fill is done (Android); only a right click gives the press up.
    if (e.button === 2) giveUp();
  };

  return (
    <>
      <Button
        className="phone-hero-button b-hold"
        data-holding={holding && !calm() ? "" : undefined}
        disabled={disabled}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={cancel}
        onPointerLeave={giveUp}
        onPointerCancel={giveUp}
        onContextMenu={menu}
        onClick={click}
        onKeyDown={keys}
        onBlur={() => setAsking(false)}
      >
        <span>
          {icon}
          {asking ? "Tap again to confirm" : children}
        </span>
      </Button>
      <span className="sr-only" role="status">
        {asking ? "Tap again to confirm" : ""}
      </span>
    </>
  );
}
