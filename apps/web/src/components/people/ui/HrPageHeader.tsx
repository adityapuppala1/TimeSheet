import { PageHeader, type PageHeaderProps } from "../../PageHeader";
import { cn } from "../../../lib/utils";

/** PageHeader on a soft accent-gradient panel. Same props; static (no looping effect). */
export function HrPageHeader({ className, ...props }: Readonly<PageHeaderProps>) {
  return <PageHeader {...props} className={cn("hr-header motion-safe:animate-fade-in", className)} />;
}
