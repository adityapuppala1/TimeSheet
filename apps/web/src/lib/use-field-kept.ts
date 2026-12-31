/**
 * A page that is drawn again in its other layout (a tablet is turned, the workspace's answer arrives) keeps what was typed, because the state
 * stands above both. The cursor would be lost: this puts it back into the field with the same name or id.
 */
import { useLayoutEffect, useRef } from "react";

const nameOf = (el: Element | null) => (el instanceof HTMLInputElement ? el.name || el.id : "");

export function useFieldKept(layout: boolean): void {
  const drawn = useRef(layout);
  const field = useRef("");
  // While it is being drawn anew the old field is still there; by the time an effect runs it is gone.
  if (drawn.current !== layout) field.current = nameOf(document.activeElement);
  useLayoutEffect(() => {
    if (drawn.current === layout) return;
    drawn.current = layout;
    const { current } = field;
    if (current) [...document.querySelectorAll("input")].find((el) => nameOf(el) === current)?.focus();
  }, [layout]);
}
