/** The person's own requests (profile values and document changes): waiting ones (with Cancel) and the last 90 days of decisions. Masked values only. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { HR_CHANGE_STATUS_TEXT, HR_CHANGE_STATUS_TONE } from "../../lib/hr-approvals";
import { documentsChanged } from "../../lib/hr-documents-changed";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrApprovalsApi, hrProfileApi, hrProfileChangesKey } from "../../services/hr-api";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrBorderBeam, HrSpotlightCard } from "./ui";

const WHEN = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

function timeline(createdAt: string, decidedAt: string | null): string {
  const requested = "Requested " + WHEN.format(new Date(createdAt));
  return decidedAt ? requested + ", decided " + WHEN.format(new Date(decidedAt)) : requested;
}

/** A document request has no values to compare: its masked words say what was asked. */
const DOCUMENT_ASKS: Record<string, string> = { "New copy": "Asked for a new copy to replace it", Removed: "Asked for it to be removed" };
const documentAsk = (i: { beforeMasked: string | null; afterMasked: string | null }) => (i.beforeMasked === "Document on file" ? DOCUMENT_ASKS[i.afterMasked ?? ""] : undefined);

export function HrSubjectChanges({ userId }: Readonly<{ userId: "me" | string }>) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: hrProfileChangesKey(userId), queryFn: () => hrProfileApi.changes(userId) });
  const [target, setTarget] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const cancel = useMutation({
    mutationFn: (id: string) => hrApprovalsApi.cancel(id),
    onSuccess: async () => {
      toast.success("Request cancelled");
      // A cancelled DOCUMENT_CHANGE also clears the notice on the Documents tab.
      await documentsChanged(qc);
      setTarget(null);
    },
    onError: (err) => toast.error("Could not cancel the request", { description: serverMessage(err, "Try again.") })
  });

  if (list.isLoading) return <Skeleton className="h-16 w-full" />;
  if (list.isError) return <p role="alert" className="text-sm text-destructive">{serverMessage(list.error, "Could not load your requests.")}</p>;
  const items = list.data ?? [];
  if (items.length === 0) return null;
  const waiting = items.filter((i) => i.status === "PENDING");
  const recent = items.filter((i) => i.status !== "PENDING");

  const row = (i: (typeof items)[number]) => (
    <li key={i.id} className="grid min-w-0 gap-1.5 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold">{i.fieldLabel}</p>
        <Badge variant={HR_CHANGE_STATUS_TONE[i.status]}>{HR_CHANGE_STATUS_TEXT[i.status]}</Badge>
      </div>
      {documentAsk(i) ? (
        <p className="text-xs text-muted-foreground">{documentAsk(i)}</p>
      ) : (
        <p className="break-all font-mono text-xs text-muted-foreground">{`${i.beforeMasked ?? "Not added"} to ${i.afterMasked ?? "Not added"}`}</p>
      )}
      <p className="text-xs text-muted-foreground">{timeline(i.createdAt, i.decidedAt)}</p>
      {i.madeByMe && i.decisionNote && <p className="whitespace-pre-line break-words text-xs">Note: {i.decisionNote}</p>}
      {i.status === "PENDING" && i.canCancel && (
        <div>
          <Button
            variant="ghost"
            className="min-h-[44px]"
            onClick={(e) => {
              opener.current = e.currentTarget;
              setTarget(i.id);
            }}
          >
            Cancel
          </Button>
        </div>
      )}
    </li>
  );

  return (
    <HrSpotlightCard role="region" aria-label="Your requests" className="relative grid min-w-0 gap-3 rounded-xl p-4 shadow-xs">
      {waiting.length > 0 && (
        <div className="grid gap-2">
          <h2 className="text-sm font-semibold">Waiting for approval</h2>
          <p className="text-xs text-muted-foreground">{waiting.length === 1 ? "1 change is waiting on HR." : `${waiting.length} changes are waiting on HR.`}</p>
          <ul className="grid gap-2">{waiting.map(row)}</ul>
        </div>
      )}
      {recent.length > 0 && (
        <div className="grid gap-2">
          <h2 className="text-sm font-semibold">Recent decisions</h2>
          <ul className="grid gap-2">{recent.map(row)}</ul>
        </div>
      )}
      <AlertDialog open={target !== null} onOpenChange={(open) => !open && !cancel.isPending && setTarget(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            const el = opener.current;
            opener.current = null;
            if (el?.isConnected) {
              e.preventDefault();
              el.focus();
            }
          }}
        >
          <AlertDialogHeader className="border-b border-border pb-3">
            <AlertDialogTitle>Cancel this request?</AlertDialogTitle>
            <AlertDialogDescription>Nobody will be able to approve it afterwards.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]" disabled={cancel.isPending}>
              Cancel
            </AlertDialogCancel>
            <Button className="min-h-[44px]" disabled={cancel.isPending} onClick={() => target && runInBackground(cancel.mutateAsync(target).catch(() => undefined))}>
              {cancel.isPending ? "Working..." : "Cancel request"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {waiting.length > 0 && <HrBorderBeam />}
    </HrSpotlightCard>
  );
}
