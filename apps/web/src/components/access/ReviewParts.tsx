/** The pieces a "Check before saving" window is made of. Used by "Roles & access" and the platform console. */
import { AlertTriangle } from "lucide-react";
import { accessTitle } from "@timesheet/shared";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

export function Lines({ title, items }: Readonly<{ title: string; items: string[] }>) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-0.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <ul className="list-disc pl-5 text-sm">
        {items.map((item) => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function stopText(stop: { key: string; because: string | null }): string {
  return stop.because ? `${accessTitle(stop.key)} (it needs ${accessTitle(stop.because)})` : accessTitle(stop.key);
}

export function PreviewError({ title = "The preview could not be worked out", onRetry }: Readonly<{ title?: string; onRetry: () => void }>) {
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <Button variant="outline" className="mt-1 min-h-[44px]" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** Why the server refused the save. */
export function NotSaved({ problems }: Readonly<{ problems: readonly string[] }>) {
  if (problems.length === 0) return null;
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle>Not saved</AlertTitle>
      <AlertDescription>
        <ul>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
