/** A document's versions (HR with can.history): who, when, status, reason, with View and Restore per older one. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import type { HrDocumentVersionView, HrDocumentView } from "@timesheet/shared";
import { compressionNote } from "../../lib/hr-document-list";
import { HR_DOCUMENT_STATUS_TEXT, documentErrorMessage, documentStatusTone, formatDocumentSize } from "../../lib/hr-documents";
import { documentsChanged, refreshIfStale } from "../../lib/hr-documents-changed";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentVersionsKey, hrDocumentsApi } from "../../services/hr-api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";

const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => WHEN.format(new Date(iso));
/** " by Asha", or "" when the person is unknown. */
const by = (person: { name: string } | null) => (person ? ` by ${person.name}` : "");
/** "Not accepted 2 Dec 2026, 10:00 by Hal", or null before a decision. */
const decidedLine = (v: HrDocumentVersionView) => (v.decidedAt ? `${HR_DOCUMENT_STATUS_TEXT[v.status]} ${when(v.decidedAt)}${by(v.decidedBy)}` : null);

export interface HrDocumentHistoryProps {
  doc: HrDocumentView;
  on: boolean;
  onView: (version: HrDocumentVersionView) => void;
  onRestored: () => void;
}

export function HrDocumentHistory({ doc, on, onView, onRestored }: Readonly<HrDocumentHistoryProps>) {
  const qc = useQueryClient();
  const [restoring, setRestoring] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<HrDocumentVersionView | null>(null);
  const history = useQuery({ queryKey: hrDocumentVersionsKey(doc.id), queryFn: () => hrDocumentsApi.versions(doc.id), retry: false });

  const restore = async (v: HrDocumentVersionView) => {
    setRestoring(v.id);
    try {
      await hrDocumentsApi.restoreVersion(v.id);
      toast.success(`Version ${v.version} is the current one again.`);
      await documentsChanged(qc);
      onRestored();
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not restore it. Try again."));
      refreshIfStale(qc, err);
    } finally {
      setRestoring(null);
    }
  };

  return (
    <section className="grid min-w-0 gap-2" aria-label="Version history">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <History className="h-4 w-4" aria-hidden="true" />
        Version history
      </h3>
      {history.isLoading && <Skeleton className="h-16 w-full" />}
      {history.isError && (
        <div role="alert" className="grid justify-items-start gap-2">
          <p className="text-sm text-destructive">{documentErrorMessage(history.error, "Could not load the versions.")}</p>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(history.refetch())}>
            Try again
          </Button>
        </div>
      )}
      {history.data?.length === 0 && <p className="text-sm text-muted-foreground">No earlier versions.</p>}
      {history.data && (
        <ol className="grid min-w-0 gap-2">
          {history.data.map((v) => (
            <li key={v.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
              <div className="grid min-w-0 gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium">{`Version ${v.version}`}</span>
                  <Badge variant={TONE_VARIANT[documentStatusTone(v.status)]}>{HR_DOCUMENT_STATUS_TEXT[v.status]}</Badge>
                  {v.isCurrent && <Badge variant="success">Current</Badge>}
                  {v.deleted && !v.purged && <Badge variant="muted">Deleted</Badge>}
                  {v.purged && <Badge variant="muted">Deleted for good</Badge>}
                </div>
                <p className="min-w-0 break-words text-xs text-muted-foreground">
                  {[`Uploaded ${when(v.uploadedAt)}${by(v.uploadedBy)}`, decidedLine(v), formatDocumentSize(v.sizeBytes), compressionNote(v)].filter(Boolean).join(" · ")}
                </p>
                {v.rejectReason && <p className="min-w-0 break-words text-xs">{`Why: ${v.rejectReason}`}</p>}
              </div>
              {!v.isCurrent && !v.deleted && !v.purged && (
                <div className="flex min-w-0 flex-wrap gap-2">
                  <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`View version ${v.version}`} onClick={() => onView(v)}>
                    View
                  </Button>
                  {on && doc.can.restoreVersion && (
                    <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Restore version ${v.version}`} disabled={restoring !== null} onClick={() => setConfirmRestore(v)}>
                      {restoring === v.id ? "Restoring..." : "Restore"}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <AlertDialog open={confirmRestore !== null} onOpenChange={(o) => !o && setConfirmRestore(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make version {confirmRestore?.version} current?</AlertDialogTitle>
            <AlertDialogDescription>It goes back to Waiting for HR.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-[44px]"
              onClick={() => {
                const v = confirmRestore;
                setConfirmRestore(null);
                if (v) runInBackground(restore(v));
              }}
            >
              Make current
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
