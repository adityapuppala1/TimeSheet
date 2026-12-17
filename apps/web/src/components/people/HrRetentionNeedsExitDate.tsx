/** People > Retention: former employees with no exit date (not yet reviewed), with "Set exit date" for hr:manage. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { useId, useRef, useState } from "react";
import { HR_NEEDS_EXIT_DATE_HELP, needsExitDateShown, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrRetentionApi, hrRetentionNeedsExitDateKey } from "../../services/hr-api";
import type { HrRetentionNeedsExitDateItem } from "@timesheet/shared";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { HrEmptyState, revealProps } from "./ui";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { EXIT_SHEET } from "./hr-exit-form";

function ExitDateForm({ item, onClose }: Readonly<{ item: HrRetentionNeedsExitDateItem; onClose: () => void }>) {
  const qc = useQueryClient();
  const id = useId();
  const [day, setDay] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    if (day === "") {
      setProblem("Choose the last working day.");
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      await hrRetentionApi.setExitDate(item.userId, day);
      toast.success("Exit date saved. The retention clock now runs for this person.");
      await qc.invalidateQueries({ queryKey: ["hr", "retention"] });
      onClose();
    } catch (e) {
      setProblem(offboardingServerMessage(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">{`Set exit date: ${item.name}`}</DialogTitle>
        <DialogDescription>The last day they worked. It can't be in the future or before they joined. This is recorded in the audit log.</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-day`}>Last working day *</Label>
          <DatePicker id={`${id}-day`} value={day} onChange={setDay} minValue={item.joinDate ?? undefined} className="min-h-[44px] w-full" />
        </div>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Not yet
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Saving..." : "Save exit date"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function HrRetentionNeedsExitDate({ writable }: Readonly<{ writable: boolean }>) {
  const q = useQuery({ queryKey: hrRetentionNeedsExitDateKey, queryFn: hrRetentionApi.needsExitDate, retry: false });
  const [target, setTarget] = useState<HrRetentionNeedsExitDateItem | null>(null);
  const items = q.data?.items ?? [];
  const more = q.data ? needsExitDateShown(items.length, q.data.total) : null;
  return (
    <section aria-labelledby="needs-exit-date-h" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="grid gap-1">
        <h2 id="needs-exit-date-h" className="text-base font-semibold">
          Needs an exit date
        </h2>
        <p className="text-sm text-muted-foreground">{HR_NEEDS_EXIT_DATE_HELP}</p>
      </div>
      {q.isLoading && <Skeleton className="h-16 w-full" aria-busy="true" aria-label="Loading people without an exit date" />}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{offboardingServerMessage(q.error)}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && items.length === 0 && <HrEmptyState icon={CalendarX} title="Everyone who left has an exit date." />}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Former employees without an exit date">
          {items.map((p, i) => (
            <li key={p.userId} {...revealProps(i, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center")}>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 break-words text-sm font-medium">{p.name}</span>
                {p.employeeCode && <span className="text-xs text-muted-foreground">{p.employeeCode}</span>}
                <Badge variant="muted">{p.status === "DELETED" ? "Deleted" : "Inactive"}</Badge>
              </div>
              {writable && (
                <Button variant="outline" className="min-h-[44px]" aria-label={`Set exit date for ${p.name}`} onClick={() => setTarget(p)}>
                  Set exit date
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {more && <p role="status" className="text-xs text-muted-foreground">{more}</p>}
      <Dialog open={target !== null} onOpenChange={(o) => !o && setTarget(null)}>
        <DialogContent className={`${EXIT_SHEET} max-md:content-start`}>{target && <ExitDateForm key={target.userId} item={target} onClose={() => setTarget(null)} />}</DialogContent>
      </Dialog>
    </section>
  );
}
