/** WHAT: small pieces the investigation screens share. */
import { CircleAlert, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import type { Tone } from "../../../lib/buddy/investigations";
import { initials } from "../../../lib/buddy/format";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../ui/card";
import { Skeleton } from "../../ui/skeleton";

const TONES: Record<Tone, string> = {
  warning: "bg-warning/15 text-warning-ink",
  success: "bg-success/15 text-success-ink",
  muted: "bg-muted text-muted-foreground",
  destructive: "bg-destructive/10 text-destructive-ink"
};
export function Pill({ tone, children }: Readonly<{ tone: Tone; children: ReactNode }>) {
  return <span className={cn("inline-block w-fit whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", TONES[tone])}>{children}</span>;
}

export function Face({ name }: Readonly<{ name: string | null }>) {
  return (
    <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-bold text-foreground">
      {name ? initials(name) : "?"}
    </span>
  );
}

export function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3 text-sm">{children}</CardContent>
    </Card>
  );
}

export function Loading({ label }: Readonly<{ label: string }>) {
  return (
    <div role="status" aria-label={label} className="grid gap-3">
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

export function Trouble({ text, retry, again = "Try again" }: Readonly<{ text: string; retry?: () => unknown; again?: string }>) {
  return (
    <div role="alert" className="grid justify-items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm font-semibold">
      <p className="flex min-w-0 items-start gap-2">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive-ink" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">{text}</span>
      </p>
      {retry && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => void retry()}>
          <RotateCcw aria-hidden="true" /> {again}
        </Button>
      )}
    </div>
  );
}
