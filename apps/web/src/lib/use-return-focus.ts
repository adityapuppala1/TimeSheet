/**
 * Where focus goes when a dialog closes. Radix returns it to a <DialogTrigger> only; every dialog here that is opened
 * from a plain button with controlled `open` state used to drop focus on <body> (a keyboard user lost their place).
 * This remembers the element that had focus when the dialog mounted and puts it back on close, unless the caller already
 * handles `onCloseAutoFocus` itself (then its handler decides, as before).
 */
import { useCallback, useState } from "react";

type CloseFocusHandler = ((event: Event) => void) | undefined;

export function useReturnFocus(own: CloseFocusHandler): (event: Event) => void {
  const [opener] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    const el = document.activeElement;
    return el instanceof HTMLElement && el !== document.body ? el : null;
  });
  return useCallback(
    (event: Event) => {
      if (own) {
        own(event);
        return;
      }
      if (opener?.isConnected) {
        event.preventDefault();
        opener.focus();
      }
    },
    [own, opener]
  );
}
