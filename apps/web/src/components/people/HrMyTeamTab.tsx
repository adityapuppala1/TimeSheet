/**
 * The Team tab of My profile: your manager and your direct reports. Read-only, and only data you can already see:
 * the manager comes from your own /auth/me record, the reports from /team/reports (the caller's own direct reports).
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { runInBackground } from "../../lib/run-in-background";
import { teamApi } from "../../services/api";
import { useAuthStore } from "../../store/auth";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

function PersonRow({ name, email, avatarUrl }: Readonly<{ name: string; email: string; avatarUrl?: string | null }>) {
  return (
    <li className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-muted/20 p-3">
      <PersonAvatar name={name} avatarUrl={avatarUrl} className="h-9 w-9" />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{email}</p>
      </div>
    </li>
  );
}

export function HrMyTeamTab() {
  const manager = useAuthStore((s) => s.user?.manager ?? null);
  const reports = useQuery({ queryKey: ["team", "reports"], queryFn: teamApi.reports, retry: false });
  return (
    <div className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-3 shadow-xs motion-safe:animate-fade-in sm:grid-cols-2 sm:p-4">
      <section aria-labelledby="my-team-manager" className="grid min-w-0 content-start gap-2">
        <h3 id="my-team-manager" className="text-sm font-semibold">
          Manager
        </h3>
        {manager ? (
          <ul className="grid min-w-0 gap-2">
            <PersonRow name={manager.name} email={manager.email} />
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No manager is set. Ask HR or an admin to add one.</p>
        )}
      </section>
      <section aria-labelledby="my-team-reports" className="grid min-w-0 content-start gap-2">
        <h3 id="my-team-reports" className="text-sm font-semibold">
          Direct reports
        </h3>
        {reports.isLoading && <Skeleton className="h-14 w-full" aria-busy="true" aria-label="Loading direct reports" />}
        {reports.isError && (
          <div role="alert" className="grid min-w-0 gap-2">
            <p className="text-sm text-destructive">Could not load your direct reports.</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(reports.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        {reports.data && reports.data.length === 0 && <p className="text-sm text-muted-foreground">Nobody reports to you.</p>}
        {reports.data && reports.data.length > 0 && (
          <ul className="grid min-w-0 gap-2">
            {reports.data.map((r) => (
              <PersonRow key={r.id} name={r.name} email={r.email} avatarUrl={r.avatarUrl} />
            ))}
          </ul>
        )}
      </section>
      <div className="sm:col-span-2">
        <Link to="/app/team" className="focus-ring inline-flex min-h-[44px] items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
          Open My team
        </Link>
      </div>
    </div>
  );
}
