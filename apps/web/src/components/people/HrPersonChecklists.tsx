/** "Checklists" on a person's HR page: their runs, and "Start joining checklist" when the viewer may start one. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { permissions, type HrChecklistRunStatus } from "@timesheet/shared";
import { HR_CHECKLISTS_OFF_BANNER, progressLabel, runDateLabel, runStatusLabel } from "../../lib/hr-checklists";
import { hrExpiryDay } from "../../lib/hr-documents";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi, hrPersonChecklistsKey } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import { HrChecklistStartDialog } from "./HrChecklistStartDialog";
import { HrProgressRing } from "./HrProgressRing";
import { revealProps } from "./ui";

const STATUS_VARIANT: Record<HrChecklistRunStatus, "default" | "success" | "muted"> = { OPEN: "default", DONE: "success", CANCELLED: "muted" };

export function HrPersonChecklists({ userId, name }: Readonly<{ userId: string; name: string }>) {
  const status = useHrmsStatus();
  const viewer = useAuthStore((s) => s.user);
  const writable = Boolean(status?.enabled.onboarding);
  const q = useQuery({ queryKey: hrPersonChecklistsKey(userId), queryFn: () => hrChecklistsApi.person(userId), retry: false });
  const [starting, setStarting] = useState(false);
  const runs = q.data ?? [];
  const isSelf = viewer?.id === userId;
  const canStart = writable && !isSelf && viewer?.permissions.includes(permissions.HR_MANAGE) === true && q.data !== undefined && !runs.some((r) => r.kind === "ONBOARDING" && r.status === "OPEN");

  return (
    <Card className="rounded-xl shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Checklists</CardTitle>
        <CardDescription>Joining checklists for this person.</CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {status && !writable && <p className="text-sm text-muted-foreground">{HR_CHECKLISTS_OFF_BANNER}</p>}
        {q.isLoading && <Skeleton className="h-12 w-full" aria-busy="true" aria-label="Loading checklists" />}
        {q.isError && (
          <div role="alert" className="grid min-w-0 gap-2">
            <p className="text-sm text-destructive">Could not load checklists.</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        {q.data && runs.length === 0 && <p className="text-sm text-muted-foreground">No checklists yet.</p>}
        {runs.length > 0 && (
          <ul className="grid min-w-0 gap-2" aria-label="Checklists for this person">
            {runs.map((r, i) => (
              <li key={r.id} {...revealProps(i, "min-w-0")}>
                <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-muted/20 p-3 transition-colors hover:border-primary/35 focus-within:border-primary/35">
                  <HrProgressRing fraction={r.progress.done / r.progress.total} className="h-14 w-14 [&>span]:text-xs">
                    <span aria-hidden="true">{`${r.progress.done}/${r.progress.total}`}</span>
                  </HrProgressRing>
                  <div className="grid min-w-0 gap-1">
                    <Link to={`/app/people/checklists/${encodeURIComponent(r.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
                      {r.templateName}
                    </Link>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <Badge variant={STATUS_VARIANT[r.status]}>{runStatusLabel(r.status)}</Badge>
                      <span>{progressLabel(r.progress)}</span>
                      <span>{`${runDateLabel(r.kind, { preJoiner: false })} ${hrExpiryDay(r.anchorDate)}`}</span>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {canStart && (
          <div>
            <Button type="button" className="min-h-[44px]" onClick={() => setStarting(true)}>
              Start joining checklist
            </Button>
          </div>
        )}
      </CardContent>
      {canStart && <HrChecklistStartDialog open={starting} subject={{ kind: "user", userId }} name={name} onClose={() => setStarting(false)} />}
    </Card>
  );
}
