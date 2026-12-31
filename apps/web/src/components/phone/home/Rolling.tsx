/** WHAT: a figure that rolls into place when it changes. It stands still when the page opens. */
import { useLayoutEffect, useRef } from "react";
import { calm } from "../../../lib/phone-motion";

export function Rolling({ value, className }: Readonly<{ value: string; className?: string }>) {
  const el = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    if (last.current === value) return;
    last.current = value;
    if (calm()) return;
    el.current?.animate?.(
      [
        { transform: "translateY(35%)", opacity: 0 },
        { transform: "none", opacity: 1 }
      ],
      { duration: 350, easing: "cubic-bezier(.22,1,.36,1)" }
    );
  }, [value]);
  return (
    <span ref={el} className={className}>
      {value}
    </span>
  );
}
