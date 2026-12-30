/** WHAT: the lines above a chat that say what does not work at the moment: read-only, offline, or no live updates. */
import { WifiOff } from "lucide-react";
import { useHere as takeOver } from "../../lib/buddy/engine";
import { useOffline } from "../../lib/buddy/outage";
import { useBuddy } from "../../lib/buddy/store";

const LINE = "flex w-full items-center gap-2 bg-warning/15 px-3 py-2 text-left text-sm font-medium";

export function ConnectionLine() {
  const state = useBuddy((s) => s.connection);
  const available = useBuddy((s) => Boolean(s.status?.available));
  const offline = useOffline();
  const icon = <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />;
  if (offline) {
    return (
      <div className={LINE} role="status" data-connection="offline">
        {icon} {available ? "You're offline. Messages will be sent when you're back." : "You're offline."}
      </div>
    );
  }
  if (!available) return null;
  if (state === "paused") {
    return (
      <button type="button" className={`${LINE} focus-ring min-h-[44px]`} data-connection="paused" onClick={takeOver}>
        {icon} Live updates are running in another window. Click here to use this one.
      </button>
    );
  }
  if (state !== "reconnecting") return null;
  // Only the live line is down: writing and sending go on.
  return (
    <div className={LINE} role="status" data-connection="reconnecting">
      {icon} Live updates are reconnecting. New messages may take a little longer to arrive.
    </div>
  );
}

export function ReadOnlyLine() {
  const status = useBuddy((s) => s.status);
  if (!status?.readOnly) return null;
  const why = {
    NOT_IN_PLAN: "Buddy Chat is no longer in your plan.",
    SERVER: "Buddy Chat is not set up on the server at the moment.",
    OFF: "Buddy Chat is switched off for your workspace."
  }[status.reason as "OFF"] ?? "Buddy Chat can only be read at the moment.";
  return (
    <p className="bg-warning/15 px-3 py-2 text-sm font-medium" role="status" data-read-only>
      {why} You can read your chats, but nothing can be sent or changed.
    </p>
  );
}

export const StatusLines = () => (
  <>
    <ReadOnlyLine />
    <ConnectionLine />
  </>
);
