/** A direct address of something this person can't open: say why, calmly, and point somewhere that works. */
import { Lock } from "lucide-react";
import { Link, useLocation } from "react-router";
import { ACCESS_ROLE_LABELS, type RoleName } from "@timesheet/shared";
import { pageClosedBy } from "../../lib/module-access";
import { useAuthStore } from "../../store/auth";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";

/** Not about the role: the workspace's plan, or its own switch. */
const FOR_EVERYBODY = {
  plan: { title: "This page is not in your plan", description: "Your workspace's plan does not include it. Nothing that was saved here is deleted, and it is back as soon as the plan includes it." },
  workspace: { title: "This page is switched off", description: "Your workspace has not switched it on. A super admin can do that in Workspace settings." }
};

export function NotForRole() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  const why = pageClosedBy(user, `${location.pathname}${location.search}`);
  const role = ACCESS_ROLE_LABELS[user?.role as RoleName] ?? "your";
  const more = (user?.heldRoles?.length ?? 0) > 1;
  const hint = more ? " If another of your roles has it, switch role from the account menu." : "";
  const text =
    why === "role"
      ? { title: "This page is not available for your role", description: `You are working as ${role}, and it is not part of that role here. Ask a super admin if you need it.${hint}` }
      : FOR_EVERYBODY[why];
  return (
    <div className="grid min-h-[50vh] content-center motion-safe:animate-fade-in">
      <h1 className="sr-only">{text.title}</h1>
      <EmptyState
        icon={Lock}
        title={text.title}
        description={text.description}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {/* Older notices and mails about an approval step lead to the Workflows page. */}
            {location.pathname === "/app/studio" && why === "role" && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/app/workflow-approvals">Steps waiting for you</Link>
              </Button>
            )}
            <Button asChild className="min-h-[44px]">
              <Link to="/app">Go to Home</Link>
            </Button>
          </div>
        }
      />
    </div>
  );
}
