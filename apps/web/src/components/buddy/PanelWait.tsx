/** WHAT: in place of a panel while its chat is not here yet: loading, not found, or could not be loaded. */
import type { BuddyChatView } from "@timesheet/shared";
import { Button } from "../ui/button";

export function PanelWait({ view, missing, failed, load }: Readonly<{ view?: BuddyChatView; missing: boolean; failed: boolean; load: () => void }>) {
  if (view) return null;
  if (missing) return <p className="p-4 text-center text-sm">This chat was not found.</p>;
  if (!failed) return <p role="status" className="p-4 text-center text-sm">Loading…</p>;
  return (
    <p role="alert" className="grid justify-items-center gap-3 p-4 text-center text-sm">
      The chat could not be loaded. <Button variant="outline" onClick={load}>Try again</Button>
    </p>
  );
}
