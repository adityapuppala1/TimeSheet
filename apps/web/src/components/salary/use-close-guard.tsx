/** A form with something typed in it asks before it closes: Escape, a press outside, the close button and Cancel all go through here. */
import { useState } from "react";
import { HrConfirmDialog } from "../people/hr-org-ui";

/**
 * `now`: what the form holds, as anything JSON can write. It counts as changed when it differs from what it held at first.
 * `dialog` goes beside the sheet, not into its form.
 */
export function useCloseGuard(now: unknown, onClose: () => void) {
  const text = JSON.stringify(now);
  const [first] = useState(text);
  const [asking, setAsking] = useState(false);
  return {
    close: () => (text === first ? onClose() : setAsking(true)),
    dialog: <HrConfirmDialog open={asking} title="Close without saving?" body="What you changed here will be lost." action="Close without saving" onClose={() => setAsking(false)} onConfirm={onClose} />
  };
}
