/** What stands in a page's place while its code is on the way: the shape of a heading and a few rows. */
import { Skeleton } from "../../ui/skeleton";

export function PageOutline() {
  return (
    <div role="status" aria-label="Loading" className="grid gap-3">
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
    </div>
  );
}
