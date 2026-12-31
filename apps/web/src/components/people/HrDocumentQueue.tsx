/**
 * The HR documents queue (People > HR documents): pending documents across people, oldest first, "Load more" by cursor.
 * Every button comes from the server's per-row `can` flags; a locked row shows "Restricted" and no actions. A download is
 * plain async (blob straight to saveBlob), never through a query or mutation cache. No count of hidden items is shown.
 */
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Eye, FileCheck2, Lock } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import type { HrDocumentQueueItem, HrDocumentView } from "@timesheet/shared";
import { documentName } from "../../lib/hr-document-list";
import { documentsChanged, refreshIfStale } from "../../lib/hr-documents-changed";
import { HR_DOCUMENTS_OFF_BANNER, HR_DOCUMENT_STATUS_TEXT, documentErrorMessage, documentStatusTone, downloadErrorMessage } from "../../lib/hr-documents";
import { cn } from "../../lib/utils";
import { usePhoneTarget } from "../phone/people/use-phone-wrap";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrDocumentQueueKey, hrDocumentsApi } from "../../services/hr-api";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrDocumentReasonDialog } from "./HrDocumentReasonDialog";
import { HrDocumentViewer } from "./HrDocumentViewer";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrEmptyState, revealProps } from "./ui";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;
const personPath = (id: string) => `/app/people/${encodeURIComponent(id)}`;

function uploadedLine(doc: HrDocumentQueueItem): string {
  const by = doc.uploadedBy ? " by " + doc.uploadedBy.name : "";
  return "Uploaded " + DAY.format(new Date(doc.uploadedAt)) + by;
}

export function HrDocumentQueue() {
  const target = usePhoneTarget();
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const on = status?.enabled.documents === true;
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (key: string, isBusy: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (isBusy) next.add(key);
      else next.delete(key);
      return next;
    });
  const [reject, setReject] = useState<HrDocumentView | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const list = useInfiniteQuery({
    queryKey: hrDocumentQueueKey,
    queryFn: ({ pageParam }) => hrDocumentsApi.queue(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };

  const download = async (doc: HrDocumentView) => {
    mark(`dl:${doc.id}`, true);
    try {
      await hrDocumentsApi.download(doc);
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    } finally {
      mark(`dl:${doc.id}`, false);
    }
  };
  const verify = async (doc: HrDocumentView) => {
    mark(`vf:${doc.id}`, true);
    try {
      await hrDocumentsApi.verify(doc.id);
      toast.success("Document verified.");
      await documentsChanged(qc);
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not verify it. Try again."));
      refreshIfStale(qc, err);
    } finally {
      mark(`vf:${doc.id}`, false);
    }
  };

  const askReason = (doc: HrDocumentView) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setReject(doc);
  };

  return (
    <div className="grid min-w-0 gap-4">
      {status?.entitled.documents && !on && (
        <Alert>
          <AlertDescription>{HR_DOCUMENTS_OFF_BANNER}</AlertDescription>
        </Alert>
      )}
      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading documents">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{documentErrorMessage(list.error, "Could not load documents.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {list.data && items.length === 0 && <HrEmptyState compact icon={FileCheck2} title="Nothing is waiting to be checked." />}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {items.map((doc, i) => {
            const can = doc.locked ? null : doc.can;
            const name = documentName(doc);
            return (
              <li key={doc.id} {...revealProps(i, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center")}>
                <div className="grid min-w-0 gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <PersonAvatar name={doc.subject.name} />
                    <Link to={personPath(doc.subject.id)} className={cn("focus-ring inline-flex min-h-[44px] min-w-0 items-center break-words text-sm font-medium underline-offset-2 hover:underline md:min-h-0", target)}>
                      {doc.subject.name}
                    </Link>
                    <span className="min-w-0 break-words text-sm text-muted-foreground">{name}</span>
                    <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>
                    {doc.purgePending && <Badge variant="warning">Deletion requested</Badge>}
                  </div>
                  <p className="min-w-0 break-words text-xs text-muted-foreground">{uploadedLine(doc)}</p>
                  {doc.locked && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Restricted
                    </p>
                  )}
                </div>
                {can && (
                  <div className="flex min-w-0 flex-wrap gap-2">
                    {can.download && (
                      <Button type="button" className="min-h-[44px]" aria-label={`View ${name} for ${doc.subject.name}`} onClick={() => setViewingId(doc.id)}>
                        <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        View
                      </Button>
                    )}
                    {can.download && (
                      <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Download ${name} for ${doc.subject.name}`} disabled={busy.has(`dl:${doc.id}`)} onClick={() => runInBackground(download(doc))}>
                        <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        {busy.has(`dl:${doc.id}`) ? "Downloading..." : "Download"}
                      </Button>
                    )}
                    {on && can.verify && (
                      <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Verify ${name} for ${doc.subject.name}`} disabled={busy.has(`vf:${doc.id}`)} onClick={() => runInBackground(verify(doc))}>
                        Verify
                      </Button>
                    )}
                    {on && can.reject && (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-[44px]"
                        aria-label={`Don't accept ${name} for ${doc.subject.name}`}
                        onClick={() => askReason(doc)}
                      >
                        Don't accept
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {list.hasNextPage && (
        <div>
          <Button type="button" variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={list.isFetchingNextPage} onClick={() => runInBackground(list.fetchNextPage())}>
            {list.isFetchingNextPage ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
      <HrDocumentViewer
        doc={items.find((d) => d.id === viewingId) ?? null}
        on={on}
        busy={busy}
        handlers={{ download: (d) => runInBackground(download(d)), verify: (d) => runInBackground(verify(d)), reject: askReason }}
        onClose={() => setViewingId(null)}
      />
      <HrDocumentReasonDialog mode="reject" doc={reject} onClose={() => setReject(null)} onCloseFocus={restoreFocus} />
    </div>
  );
}
