/** In place of a tab whose part this person's role, or the workspace's plan, does not have: it says so instead of failing to load. */
import { Lock } from "lucide-react";
import { accessTitle } from "@timesheet/shared";
import { useAuthStore } from "../../store/auth";
import { EmptyState } from "../ui/empty-state";

export function PartClosed({ part }: Readonly<{ part: string }>) {
  const byPlan = useAuthStore((s) => Boolean(s.user?.planModules?.includes(part)));
  return (
    <EmptyState
      icon={Lock}
      title={`"${accessTitle(part)}" is not ${byPlan ? "in your plan" : "available for your role"}`}
      description={byPlan ? "Nothing that was saved here is deleted, and it is back as soon as the plan includes it." : "Ask a super admin if you need it. Nothing that was saved here is deleted."}
    />
  );
}
