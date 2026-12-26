/** Small shared pieces of the phase 5 screens. */
import type { ReactNode } from "react";
import { HrLoadError, HR_CARD_CLASS } from "../people/hr-org-ui";
import { Skeleton } from "../ui/skeleton";
import { errorStatus } from "./use-hr-write";

export function Panel({ title, id, badge, children, actions }: Readonly<{ title: string; id?: string; badge?: ReactNode; children: ReactNode; actions?: ReactNode }>) {
  return (
    <section id={id} aria-label={title} className={`${HR_CARD_CLASS} grid-cols-1`}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold">{title}{badge}</h2>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

interface Loaded<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

/** Loading, a refusal (no "Try again" for what is not there), or the content. `quiet`: a card that may not apply shows nothing. */
export function Load<T>({ q, fallback, quiet = false, children }: Readonly<{ q: Loaded<T>; fallback: string; quiet?: boolean; children: (data: T) => ReactNode }>) {
  if (q.data !== undefined && q.data !== null) return <>{children(q.data)}</>;
  if (q.isLoading) return <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading" />;
  if (!q.isError) return null;
  const status = errorStatus(q.error);
  if (quiet && (status === 404 || status === 403)) return null;
  return <HrLoadError error={q.error} fallback={fallback} onRetry={q.refetch} />;
}

export function Facts({ rows }: Readonly<{ rows: ReadonlyArray<readonly [string, ReactNode]> }>) {
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
