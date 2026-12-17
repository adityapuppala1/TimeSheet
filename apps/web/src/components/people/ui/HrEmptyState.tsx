import { cn } from "../../../lib/utils";
import { EmptyState, type EmptyStateProps } from "../../ui/empty-state";

/** EmptyState with the HRMS accent wash and tinted icon. Same props. */
export function HrEmptyState({ className, ...props }: Readonly<EmptyStateProps>) {
  return <EmptyState {...props} className={cn("hr-empty motion-safe:animate-fade-in", className)} />;
}
