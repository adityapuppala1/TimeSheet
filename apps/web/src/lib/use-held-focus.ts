/**
 * A control that is disabled while it has the keyboard focus drops that focus on <body>, and whoever works with the keyboard has lost
 * their place. Most settings are disabled only while they are saved, right after being pressed. So as long as the focus is on it, such a
 * control is `held`: it says that it is disabled (aria-disabled) and must ignore presses, but keeps the focus. It is really disabled once
 * the focus has moved on.
 */
import { useState, type FocusEvent } from "react";

export function useHeldFocus(disabled: boolean | undefined) {
  const [focused, setFocused] = useState(false);
  return {
    held: Boolean(disabled) && focused,
    onFocus: () => setFocused(true),
    // Another window in front also blurs it, but the focus is still here on the way back.
    onBlur: (event: FocusEvent<HTMLElement>) => setFocused(document.activeElement === event.currentTarget)
  };
}
