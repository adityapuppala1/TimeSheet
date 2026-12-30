/** WHAT: the lines of Private chat that say what is so: the trial, switched off, stopped, offline, and the small notes inside a chat. */
import { TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { usePrivate } from "../../../lib/buddy/private";
import { useOffline } from "../../../lib/buddy/outage";
import { cn } from "../../../lib/utils";

/** On every private screen while it is a trial. */
export function TrialLine() {
  const trial = usePrivate((s) => Boolean(s.server?.trial));
  if (!trial) return null;
  return (
    <p className="flex items-center gap-2 border-b border-warning/40 bg-warning/15 px-3 py-2 text-sm font-semibold" data-trial>
      <TriangleAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" /> Trial. Not reviewed. Don't write anything secret.
    </p>
  );
}

/** Why nothing can be sent although what is here can be read. */
function stoppedWords(reason: string | null | undefined, peopleMax: number): string {
  if (reason === "TRIAL_ENDED") return "The trial of Private chat has ended. You can still read what is on this device.";
  if (reason === "TRIAL_FULL") return `The trial is full. Up to ${peopleMax} people can take part. Ask your administrator.`;
  return "Private chat is switched off. You can still read what is on this device.";
}

export function PrivateStateLines() {
  const server = usePrivate((s) => s.server);
  const stopped = usePrivate((s) => s.stopped);
  const stray = usePrivate((s) => s.stray);
  const offline = useOffline();
  return (
    <>
      <TrialLine />
      {server?.mode === "STOPPED" && (
        <p role="status" className="border-b border-border bg-info/10 px-3 py-2 text-sm font-medium" data-read-only>
          {stoppedWords(server.reason, server.trial?.peopleMax ?? 25)}
        </p>
      )}
      {stopped && (
        <p role="alert" className="border-b border-destructive bg-destructive/10 px-3 py-2 text-sm">
          Private chat is stopped on this device. The server gave a security key for you that isn't yours. Your messages are still here. Tell your administrator.
        </p>
      )}
      {stray && (
        <p role="status" className="border-b border-warning/40 bg-warning/15 px-3 py-2 text-sm">
          Messages are waiting that can't be put into a chat.
        </p>
      )}
      {offline && (
        <p role="status" className="flex items-center gap-2 bg-warning/15 px-3 py-2 text-sm font-medium" data-connection="offline">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" /> You are offline. Messages are not sent until you are back.
        </p>
      )}
    </>
  );
}

/** A note between the messages. `warn`: something the person should look at. */
export function Note({ icon: Icon, warn = false, children }: Readonly<{ icon?: LucideIcon; warn?: boolean; children: ReactNode }>) {
  return (
    <div className="my-2 flex justify-center" data-note={warn ? "warn" : "plain"}>
      <div className={cn("flex max-w-[min(520px,100%)] items-start gap-2 text-xs", warn ? "rounded-lg border border-warning/60 bg-warning/10 px-3 py-1.5" : "px-1 text-muted-foreground")}>
        {Icon && <Icon className={cn("mt-px h-3.5 w-3.5 shrink-0", warn && "text-warning")} aria-hidden="true" />}
        <span className="min-w-0 wrap-anywhere">{children}</span>
      </div>
    </div>
  );
}
