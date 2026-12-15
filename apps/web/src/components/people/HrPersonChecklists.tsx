/** "Checklists" on a person's HR page: their runs, and "Start joining checklist" when the viewer may start one. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { permissions, type HrChecklistRunStatus } from "@timesheet/shared";
import { HR_CHECKLISTS_OFF_BANNER, progressLabel, runStatusLabel } from "../../lib/hr-checklists";
import { hrExpiryDay } from "../../lib/hr-documents";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi, hrPersonChecklistsKey } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { HrChecklistStartDialog } from "./HrChecklistStartDialog";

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
    <Card>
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
          <>
            <ul className="grid min-w-0 gap-2 md:hidden" aria-label="Checklists for this person">
              {runs.map((r) => (
                <li key={r.id} className="grid min-w-0 gap-1 rounded-lg border border-border p-3">
                  <Link to={`/app/people/checklists/${encodeURIComponent(r.id)}`} className="focus-ring flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-medium hover:underline">
                    {r.templateName}
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant={STATUS_VARIANT[r.status]}>{runStatusLabel(r.status)}</Badge>
                    <span>{progressLabel(r.progress)}</span>
                    <span>{`Join date ${hrExpiryDay(r.anchorDate)}`}</span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden min-w-0 overflow-x-auto rounded-lg border border-border md:block">
              <Table>
                <TableCaption className="sr-only">Checklists for this person</TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Checklist</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Progress</TableHead>
                    <TableHead>Join date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="min-w-0">
                        <Link to={`/app/people/checklists/${encodeURIComponent(r.id)}`} className="focus-ring inline-flex min-h-[44px] min-w-0 items-center break-words rounded font-medium hover:underline">
                          {r.templateName}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[r.status]}>{runStatusLabel(r.status)}</Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{progressLabel(r.progress)}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{hrExpiryDay(r.anchorDate)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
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
