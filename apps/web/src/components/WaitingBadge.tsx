/** The count beside "Waiting for me" in a menu. No badge while loading; a failed part is shown, not counted as nothing. */
import { cn } from "../lib/utils";
import { useWaitingCount } from "./useWaitingCount";

export function WaitingBadge({ slim }: Readonly<{ slim: boolean }>) {
  const { count, known, failed } = useWaitingCount();
  if (failed) return <Badge slim={slim} text={count > 0 ? `${Math.min(count, 99)}+` : "!"} label="Not everything that waits for you could be loaded" />;
  if (!known || count === 0) return null;
  return <Badge slim={slim} text={count > 99 ? "99+" : String(count)} label={`${count} waiting for you`} />;
}

function Badge({ slim, text, label }: Readonly<{ slim: boolean; text: string; label: string }>) {
  return (
    <span className={cn("rounded-full bg-primary px-1.5 text-[10px] font-bold leading-4 text-primary-foreground tabular-nums", slim ? "absolute right-1 top-1" : "ml-auto")} data-testid="nav-waiting">
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
