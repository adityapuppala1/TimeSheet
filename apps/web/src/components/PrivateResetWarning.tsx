/**
 * What a password reset takes with it where Private chat can have been used: the person's private chat devices, and with them their private messages.
 * Said before the reset, in every dialog that resets (the Users page, one or many, and the platform console), and in the edit dialog beside a changed email address or a new HR role.
 */
import { AlertTriangle } from "lucide-react";
import { useBuddyStatus } from "../lib/buddy-shell";

export function PrivateResetWarning({ show }: Readonly<{ show: boolean }>) {
  if (!show) return null;
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-lg bg-warning/15 p-3 text-left text-sm text-foreground">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
      <p className="min-w-0">Their private chat devices are removed, and they can't open their private messages any more.</p>
    </div>
  );
}

/** The same, asking the server about the workspace one is signed in to. Put inside a dialog, so it asks only when one opens. */
export function WorkspacePrivateResetWarning() {
  const { data } = useBuddyStatus();
  return <PrivateResetWarning show={data?.privatePossible === true} />;
}
