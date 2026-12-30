/** In front of the checking pages: they are there for a named right only. Whoever doesn't hold it gets "not found". */
import type { ReactNode } from "react";
import { useSalaryAccess } from "../../../lib/use-hr-salary";
import { PayNotFound } from "../../pay/pay-ui";
import { HrLoadError } from "../../people/hr-org-ui";
import { Skeleton } from "../../ui/skeleton";

export function DeskGate({ children }: Readonly<{ children: ReactNode }>) {
  const access = useSalaryAccess();
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  if (!access.data) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading tax declarations" />;
  return access.data.proofs ? children : <PayNotFound />;
}
