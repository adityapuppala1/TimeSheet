/** "Showing #tag", with a button that takes the filter away. */
import { X } from "lucide-react";

export function TagFilter({ tag, onClear }: Readonly<{ tag: string; onClear: () => void }>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
      <span className="text-sm text-muted-foreground">Showing</span>
      <button type="button" onClick={onClear} aria-label={`Remove the filter #${tag}`} className="focus-ring inline-flex min-h-12 min-w-0 items-center gap-2 rounded-full border border-primary/40 bg-primary/10 pl-4 pr-3 text-sm font-semibold">
        <span className="min-w-0 break-all">{`#${tag}`}</span>
        <X className="h-4 w-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  );
}

/** Who HR named that won't be told, as HR sees it after saving. */
export function NotTold({ people }: Readonly<{ people: readonly { name: string; left: boolean; inAudience: boolean }[] | undefined }>) {
  const names = (people ?? []).filter((p) => !p.inAudience && !p.left).map((p) => p.name);
  if (names.length === 0) return null;
  return <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">{`Not told about the mention, because they can't see this: ${names.join(", ")}.`}</p>;
}
