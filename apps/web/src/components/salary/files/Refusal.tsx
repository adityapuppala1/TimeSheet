/** A refusal in the server's words. The focus goes to it, so a keyboard or screen reader user lands on what went wrong. */
import { useEffect, useRef, type ReactNode } from "react";
import { NoteBox } from "../../exit-work/exit-ui";

export function Refusal({ children }: Readonly<{ children: ReactNode }>) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // After a dialog or a redrawn button has settled.
    const timer = window.setTimeout(() => box.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [children]);
  return (
    <div ref={box} tabIndex={-1} className="focus-ring min-w-0 rounded-lg">
      <NoteBox tone="warn" role="alert">{children}</NoteBox>
    </div>
  );
}
