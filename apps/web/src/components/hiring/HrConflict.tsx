/** A refused write, in the server's words. After a conflict it offers to load what is there now. */
import { Button } from "../ui/button";

export function HrProblem({ text, onReload }: Readonly<{ text: string | null; onReload?: () => void }>) {
  if (!text) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 px-3 py-2">
      <p role="alert" className="min-w-0 break-words text-sm text-destructive">{text}</p>
      {onReload && <Button type="button" variant="outline" className="min-h-[44px]" onClick={onReload}>Load the latest</Button>}
    </div>
  );
}
