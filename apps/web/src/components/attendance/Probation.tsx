/**
 * 7.6 probation. ProbationAdminView (Organisation -> Probation, admins): counts, the table, and the
 * Confirm / Extend dialogs. ProbationProfileCard (Profile): the signed-in person's own status and end
 * date. Both render nothing while probation is off (the API answers null / 403 then).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserCheck } from "lucide-react";
import { useState } from "react";
import { PROBATION_TEXT, PROBATION_TONE } from "../../lib/hr-ui";
import { runInBackground } from "../../lib/run-in-background";
import { probationApi, type ProbationPerson } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { EmptyState } from "../ui/empty-state";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, SectionCard } from "./attendance-ui";
import { useProbationEnabled } from "./WorkFromHome";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

export function ProbationAdminView() {
  const qc = useQueryClient();
  const on = useProbationEnabled();
  const list = useQuery({ queryKey: ["attendance", "probation", "list"], queryFn: probationApi.list, enabled: on, retry: false });
  const [dialog, setDialog] = useState<{ kind: "confirm" | "extend"; person: ProbationPerson } | null>(null);
  const [note, setNote] = useState("");
  const [endDate, setEndDate] = useState("");
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setDialog(null);
    setNote("");
    setEndDate("");
    setError(null);
  };
  const done = (msg: string) => {
    toast.success(msg);
    close();
    runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "probation"] }));
  };
  const confirm = useMutation({
    mutationFn: (p: ProbationPerson) => probationApi.confirm(p.userId, note.trim() || undefined),
    onSuccess: () => done("Probation confirmed"),
    onError: (err) => setError(serverMessage(err, "Could not confirm. Try again."))
  });
  const extend = useMutation({
    mutationFn: (p: ProbationPerson) => probationApi.extend(p.userId, endDate, note.trim()),
    onSuccess: () => done("Probation extended"),
    onError: (err) => setError(serverMessage(err, "Could not extend. Try again."))
  });

  if (!on) return <EmptyState icon={UserCheck} title="Probation tracking is not switched on" description="Turn it on in Workspace Settings, Attendance & Leave." />;
  const data = list.data;
  const counts = data
    ? [
        ["Overdue", data.counts.overdue],
        ["Due for review", data.counts.due],
        ["On probation", data.counts.onProbation],
        ["Not tracked", data.counts.unknown]
      ]
    : [];

  return (
    <SectionCard title="Probation" description={data ? `${data.months}-month default; reminders ${data.reminderDays} days before the end` : undefined} headingId="probation-admin">
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" />}
      {list.isError && <CardError message="Probation could not be loaded." onRetry={() => runInBackground(list.refetch())} />}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Probation by status">
            {counts.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-border bg-card p-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 text-xl font-black tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {Boolean(data.counts.settled) && (
            <p className="text-xs text-muted-foreground">
              {data.counts.settled} {data.counts.settled === 1 ? "person's" : "people's"} probation ended more than 90 days ago, before it was tracked, so they are not listed. Set a probation end date on a person to track them again.
            </p>
          )}
          {data.people.length === 0 && <EmptyState compact icon={UserCheck} title="No one on probation" description="People with a join date appear here until they are confirmed." />}
          {data.people.length > 0 && (
            <div className="min-w-0 overflow-x-auto rounded-md border border-border">
              <table className="w-full border-collapse text-sm" aria-label="Probation">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th scope="col" className="px-3 py-2 font-medium">Person</th>
                    <th scope="col" className="px-3 py-2 font-medium">Joined</th>
                    <th scope="col" className="px-3 py-2 font-medium">Ends</th>
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.userId} className="border-t border-border">
                      <th scope="row" className="px-3 py-2 text-left font-medium">
                        <span className="block truncate">{p.name}</span>
                        {p.managerName && <span className="block truncate text-xs font-normal text-muted-foreground">Manager: {p.managerName}</span>}
                      </th>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">{p.joinDate ?? "–"}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {p.endDate ?? "–"}
                        {p.extended && <Badge variant="info" className="ml-1.5">Extended</Badge>}
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={PROBATION_TONE[p.status]}>{PROBATION_TEXT[p.status]}</Badge>
                      </td>
                      <td className="px-3 py-2">
                        {p.status !== "CONFIRMED" && (
                          <span className="flex flex-wrap justify-end gap-1.5">
                            <Button size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => setDialog({ kind: "confirm", person: p })}>
                              Confirm
                            </Button>
                            <Button size="sm" variant="outline" className="min-h-[44px] sm:min-h-8" onClick={() => setDialog({ kind: "extend", person: p })}>
                              Extend
                            </Button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent data-testid="probation-dialog">
          {dialog && (
            <>
              <DialogHeader>
                <DialogTitle>{dialog.kind === "confirm" ? `Confirm ${dialog.person.name}` : `Extend probation for ${dialog.person.name}`}</DialogTitle>
                <DialogDescription>
                  {dialog.kind === "confirm" ? "They are told they are confirmed. A note is optional." : `Current end date: ${dialog.person.endDate ?? "not set"}. They are told about the new date and the reason.`}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3">
                {dialog.kind === "extend" && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="prob-end">New end date</Label>
                    <DatePicker id="prob-end" value={endDate} onChange={setEndDate} minValue={dialog.person.endDate ?? undefined} className="w-full" placeholder="New end date" />
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor="prob-note">{dialog.kind === "confirm" ? "Note (optional)" : "Reason (required)"}</Label>
                  <Textarea id="prob-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
                {error && (
                  <p role="alert" className="text-sm text-destructive-ink">
                    {error}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={close}>
                  Not now
                </Button>
                {dialog.kind === "confirm" ? (
                  <Button disabled={confirm.isPending} onClick={() => confirm.mutate(dialog.person)}>
                    Confirm probation
                  </Button>
                ) : (
                  <Button disabled={extend.isPending || !endDate || note.trim().length < 3} onClick={() => extend.mutate(dialog.person)}>
                    Extend probation
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

/** "Confirmed on 2026-01-02", "Ends 2026-03-01", or nothing. */
function probationDateNote(p: { status: string; confirmedAt?: string | null; endDate?: string | null }): string | null {
  if (p.status === "CONFIRMED" && p.confirmedAt) return `Confirmed on ${new Date(p.confirmedAt).toLocaleDateString("en-CA")}`;
  return p.endDate ? `Ends ${p.endDate}` : null;
}

export function ProbationProfileCard() {
  const user = useAuthStore((s) => s.user);
  const mine = useQuery({ queryKey: ["attendance", "probation", "me"], queryFn: probationApi.me, enabled: Boolean(user), retry: false, staleTime: 60_000 });
  const p = mine.data;
  if (!p) return null;
  return (
    <Card data-testid="probation-profile-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <UserCheck className="h-4 w-4" aria-hidden="true" />
          Probation
        </CardTitle>
        <CardDescription>Your probation status.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3 text-sm">
        <Badge variant={PROBATION_TONE[p.status]}>{PROBATION_TEXT[p.status]}</Badge>
        {probationDateNote(p) && <span className="text-muted-foreground">{probationDateNote(p)}</span>}
      </CardContent>
    </Card>
  );
}
