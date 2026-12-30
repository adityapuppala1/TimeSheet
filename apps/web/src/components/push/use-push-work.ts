/** WHAT: one change at a time, and what went wrong said out loud: the browser's refusals in their own words, the server's as it sent them. */
import { useRef, useState } from "react";
import { sayError } from "../../lib/buddy/errors";
import { PushFailed } from "../../lib/pwa/push";
import { runInBackground } from "../../lib/run-in-background";
import { toast } from "../ui/toaster";

export function usePushWork() {
  const [busy, setBusy] = useState(false);
  // `busy` is drawn a moment later. The second press of a double click can come before that.
  const working = useRef(false);
  const run = (work: () => Promise<unknown>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    runInBackground(
      work()
        .catch((error: unknown) => toast.error(error instanceof PushFailed ? error.message : sayError(error)))
        .finally(() => {
          working.current = false;
          setBusy(false);
        })
    );
  };
  return { busy, run };
}
