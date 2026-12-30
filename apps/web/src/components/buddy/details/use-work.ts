/** WHAT: one change at a time, with what went wrong said out loud. */
import { useRef, useState } from "react";
import { sayError } from "../../../lib/buddy/errors";
import { runInBackground } from "../../../lib/run-in-background";
import { toast } from "../../ui/toaster";

export const SELECT = "focus-ring h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-2";
/** Compact with a mouse, 44px on a touch screen. */
export const COMPACT = "h-[36px] pointer-coarse:h-[44px]";

export function useWork() {
  const [busy, setBusy] = useState(false);
  // `busy` is drawn a moment later. The second press of a double click can come before that.
  const working = useRef(false);
  const run = (work: () => Promise<unknown>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    runInBackground(
      work()
        .catch((error: unknown) => toast.error(sayError(error)))
        .finally(() => {
          working.current = false;
          setBusy(false);
        })
    );
  };
  return { busy, run };
}
