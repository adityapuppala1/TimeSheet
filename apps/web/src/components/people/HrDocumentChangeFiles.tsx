/** A DOCUMENT_CHANGE request on the approvals card: the current file and, for a replacement, the proposed one. */
import { useQuery } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { useState } from "react";
import type { HrDocumentView } from "@timesheet/shared";
import { documentName } from "../../lib/hr-document-list";
import { documentErrorMessage, downloadErrorMessage, formatDocumentSize, hrExpiryDay } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrApprovalDocumentKey, hrApprovalsApi, hrDocumentsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Button } from "../ui/button";
import { FileTypeIcon } from "../ui/file-dropzone";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrDocumentViewer } from "./HrDocumentViewer";

function FileTile({ title, doc, onView }: Readonly<{ title: string; doc: HrDocumentView | null; onView: (doc: HrDocumentView) => void }>) {
  return (
    <div className="grid min-w-0 content-start gap-2 rounded-md border border-border bg-muted/30 p-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      {!doc && <p className="text-sm text-muted-foreground">Not available.</p>}
      {doc && (
        <>
          <div className="flex min-w-0 items-start gap-2">
            <FileTypeIcon name={doc.fileName} />
            <div className="grid min-w-0 gap-0.5">
              <span className="min-w-0 break-words text-sm font-medium">{documentName(doc)}</span>
              <span className="text-xs text-muted-foreground">{[formatDocumentSize(doc.sizeBytes), doc.expiresOn ? `Expires ${hrExpiryDay(doc.expiresOn)}` : null].filter(Boolean).join(" · ")}</span>
            </div>
          </div>
          {!doc.locked && doc.can.download && (
            <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" aria-label={`View ${title.toLowerCase()}`} onClick={() => onView(doc)}>
              <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
              View
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function HrDocumentChangeFiles({ requestId, status, makerId }: Readonly<{ requestId: string; status: string; makerId: string }>) {
  const own = useAuthStore((s) => s.user?.id) === makerId;
  const [viewing, setViewing] = useState<HrDocumentView | null>(null);
  const change = useQuery({ queryKey: hrApprovalDocumentKey(requestId, status), queryFn: () => hrApprovalsApi.document(requestId), retry: false });

  if (change.isLoading) return <Skeleton className="h-28 w-full" aria-label="Loading the files" />;
  if (change.isError) {
    return (
      <div role="alert" className="grid justify-items-start gap-2 rounded-md border border-destructive/40 p-3">
        <p className="text-sm text-destructive">{documentErrorMessage(change.error, "Could not load the files.")}</p>
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(change.refetch())}>
          Try again
        </Button>
      </div>
    );
  }
  const data = change.data;
  if (!data || (!data.current && !data.proposed)) return <p className="text-sm text-muted-foreground">The files are no longer available.</p>;
  const removal = data.action === "REMOVE";
  const asked = `${own ? "You" : "They"} asked to ${removal ? "remove" : "replace"} this document.`;
  // Once approved, what was current is the old one and the proposal has taken its place.
  const approved = status === "APPROVED";
  const download = async (doc: HrDocumentView) => {
    try {
      await hrDocumentsApi.download(doc);
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    }
  };
  return (
    <div className="grid min-w-0 gap-2">
      <p className="text-sm">{asked}</p>
      <div className={removal ? "grid min-w-0 gap-2" : "grid min-w-0 gap-2 sm:grid-cols-2"}>
        <FileTile title={approved && !removal ? "Previous file" : "Current file"} doc={data.current} onView={setViewing} />
        {!removal && <FileTile title={approved ? "New file" : "Proposed file"} doc={data.proposed} onView={setViewing} />}
      </div>
      <HrDocumentViewer doc={viewing} on={false} handlers={{ download: (doc) => runInBackground(download(doc)) }} onClose={() => setViewing(null)} />
    </div>
  );
}
