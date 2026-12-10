/**
 * A titled Insights section with its own loading skeleton and error state, so one failed query
 * never blanks the page. The heading carries a one-line explanation of what the section shows.
 */
import type { ReactNode } from "react";
import { runInBackground } from "../../../lib/run-in-background";
import { Skeleton } from "../../ui/skeleton";
import { CardError, SectionCard } from "../attendance-ui";

export interface SectionQuery {
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
}

export function InsightSection({
  id,
  title,
  description,
  query,
  skeletonClass = "h-32",
  action,
  children
}: Readonly<{ id: string; title: string; description: string; query: SectionQuery; skeletonClass?: string; action?: ReactNode; children: ReactNode }>) {
  let body = children;
  if (query.isLoading) body = <Skeleton className={`${skeletonClass} w-full`} aria-busy="true" aria-label={`Loading ${title}`} />;
  else if (query.isError) body = <CardError message={`${title} could not be loaded.`} onRetry={() => runInBackground(query.refetch())} />;
  return (
    <SectionCard title={title} description={description} headingId={id} action={action}>
      {body}
    </SectionCard>
  );
}
