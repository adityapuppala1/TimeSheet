/**
 * In front of every salary page: says so when the plan doesn't include Salary and tax or the workspace has it switched off. The pages ask
 * for the reader's rights only where the module is there, so without this they would wait for an answer that never comes.
 */
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useHrmsStatusQuery } from "../../lib/use-hrms";
import { HrLoadError } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const CLOSED = {
  plan: { title: "Salary and tax is not in your plan", description: "Your workspace's plan does not include it. Nothing that was saved here is deleted, and it is back as soon as the plan includes it." },
  off: { title: "Salary and tax is switched off", description: "Your workspace has not switched it on. A super admin can do that in Workspace settings." }
} as const;

export function SalaryGate({ children }: Readonly<{ children: ReactNode }>) {
  const status = useHrmsStatusQuery();
  if (status.isError) return <HrLoadError error={status.error} fallback="The page could not be loaded." onRetry={() => status.refetch()} />;
  if (!status.data) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading" />;
  const { entitled, enabled } = status.data;
  if (entitled.salary && enabled.salary) return children;
  const text = entitled.salary ? CLOSED.off : CLOSED.plan;
  return <HrEmptyState icon={Lock} title={text.title} description={text.description} action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/my-work">Go to my work</Link></Button>} />;
}
