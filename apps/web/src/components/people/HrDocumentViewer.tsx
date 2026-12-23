/**
 * Round 3: the in-page document viewer (a side panel). The bytes come from the same audited download route as
 * Download, as a Blob turned into an object URL for this panel only (never a query cache, never navigated to,
 * revoked on close). PDFs render in the browser's own PDF viewer (an iframe on the blob), images inline. Every
 * action comes from the server's `can` flags: the owner sees Download and New version; HR with hr:manage also
 * sees Delete and the version history (who, when, status, reason) with View and Restore per older version.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileText, History, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { hrDocumentMimes, type HrDocumentVersionView, type HrDocumentView } from "@timesheet/shared";
import { HR_DOCUMENT_STATUS_TEXT, documentErrorMessage, documentStatusTone, downloadErrorMessage, formatDocumentSize } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentVersionsKey, hrDocumentsApi } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";

const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => WHEN.format(new Date(iso));
/** " by Asha", or "" when the person is unknown. */
const by = (person: { name: string } | null) => (person ? ` by ${person.name}` : "");
/** "Not accepted 2 Dec 2026, 10:00 by Hal", or null before a decision. */
const decidedLine = (v: HrDocumentVersionView) => (v.decidedAt ? `${HR_DOCUMENT_STATUS_TEXT[v.status]} ${when(v.decidedAt)}${by(v.decidedBy)}` : null);

/** "Compressed 3.4 MB → 556 KB", or null when nothing was saved (or the size before is unknown). */
export function compressionNote(doc: { sizeBytes: number; originalSizeBytes: number | null }): string | null {
  if (doc.originalSizeBytes === null || doc.originalSizeBytes <= doc.sizeBytes) return null;
  return `Compressed ${formatDocumentSize(doc.originalSizeBytes)} → ${formatDocumentSize(doc.sizeBytes)}`;
}

export interface HrDocumentViewerProps {
  doc: HrDocumentView | null;
  onClose: () => void;
  onNewVersion: (doc: HrDocumentView) => void;
  onDelete: (doc: HrDocumentView) => void;
  /** The documents module: write actions need it on (Download and Delete do not). */
  on: boolean;
}

export function HrDocumentViewer({ doc, onClose, onNewVersion, onDelete, on }: Readonly<HrDocumentViewerProps>) {
  const qc = useQueryClient();
  // Which version the panel shows: the document itself, or an older version HR picked from the history.
  const [shown, setShown] = useState<{ id: string; mime: string; label: string } | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<HrDocumentVersionView | null>(null);

  useEffect(() => {
    setShown(doc ? { id: doc.id, mime: doc.mime, label: "Current version" } : null);
  }, [doc]);

  const canOpen = !!doc && !doc.locked && doc.can.download;
  useEffect(() => {
    if (!shown || !canOpen) return;
    let alive = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setLoadError(null);
    hrDocumentsApi
      .fetchBlob(shown.id)
      .then((blob) => {
        if (!alive) return;
        // Always re-typed to one of the four stored types (the server's sniffed type, from the view): the same-origin iframe
        // then only ever renders a PDF or an image, never HTML, whatever a proxy said the response was.
        if (!(hrDocumentMimes as readonly string[]).includes(shown.mime)) throw new Error("unsupported type");
        objectUrl = URL.createObjectURL(new Blob([blob], { type: shown.mime }));
        setUrl(objectUrl);
      })
      .catch((err: unknown) => {
        if (alive) setLoadError(downloadErrorMessage(err));
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [shown, canOpen]);

  const history = useQuery({
    queryKey: hrDocumentVersionsKey(doc?.id ?? ""),
    queryFn: () => hrDocumentsApi.versions(doc!.id),
    enabled: !!doc && doc.can.history,
    retry: false
  });

  const download = async () => {
    if (!doc || !shown) return;
    setDownloading(true);
    try {
      await hrDocumentsApi.download({ id: shown.id, fileName: doc.fileName });
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const restore = async (v: HrDocumentVersionView) => {
    setRestoring(v.id);
    try {
      await hrDocumentsApi.restoreVersion(v.id);
      toast.success(`Version ${v.version} is the current one again.`);
      await qc.invalidateQueries({ queryKey: ["hr", "documents"] });
      onClose();
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not restore it. Try again."));
    } finally {
      setRestoring(null);
    }
  };

  const note = doc ? compressionNote(doc) : null;
  const isImage = shown?.mime.startsWith("image/") ?? false;
  return (
    <Sheet open={doc !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-2xl">
        {doc && (
          <>
            <SheetHeader className="border-b border-border pb-3">
              <SheetTitle className="flex min-w-0 flex-wrap items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 break-words">{doc.type.name}</span>
                <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>
                {doc.version > 1 && <Badge variant="muted">{`Version ${doc.version}`}</Badge>}
              </SheetTitle>
              <SheetDescription className="min-w-0 break-words">
                {[`Uploaded ${when(doc.uploadedAt)}${by(doc.uploadedBy)}`, formatDocumentSize(doc.sizeBytes), note].filter(Boolean).join(" · ")}
              </SheetDescription>
              {doc.status === "REJECTED" && doc.rejectReason && <p className="min-w-0 break-words text-sm">{`Why: ${doc.rejectReason}`}</p>}
            </SheetHeader>

            <div className="flex min-w-0 flex-wrap gap-2">
              {doc.can.download && (
                <Button type="button" variant="outline" className="min-h-[44px]" disabled={downloading} onClick={() => runInBackground(download())}>
                  <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {downloading ? "Downloading..." : "Download"}
                </Button>
              )}
              {on && doc.can.newVersion && (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onNewVersion(doc)}>
                  <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  New version
                </Button>
              )}
              {doc.can.delete && (
                <Button type="button" variant="ghost" className="min-h-[44px] text-destructive" onClick={() => onDelete(doc)}>
                  Delete
                </Button>
              )}
            </div>

            {shown && shown.id !== doc.id && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <Badge variant="warning">{shown.label}</Badge>
                <Button type="button" variant="link" className="min-h-[44px] px-0" onClick={() => setShown({ id: doc.id, mime: doc.mime, label: "Current version" })}>
                  Back to the current version
                </Button>
              </div>
            )}

            <div className="min-h-[320px] min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-muted/30">
              {!canOpen && <p className="p-4 text-sm text-muted-foreground">You can't open this document.</p>}
              {canOpen && loadError && (
                <p role="alert" className="p-4 text-sm text-destructive">
                  {loadError}
                </p>
              )}
              {canOpen && !loadError && !url && <Skeleton className="h-[60vh] w-full" aria-label="Loading the document" />}
              {canOpen && url && isImage && <img src={url} alt={doc.type.name} className="mx-auto max-h-[75vh] w-auto max-w-full object-contain" />}
              {canOpen && url && !isImage && (
                // Deliberately NOT sandboxed: Chrome blocks PDFs inside sandboxed frames. Safe because the blob is re-typed to
                // application/pdf only (see hrDocumentMimes), so no HTML or SVG can render here.
                <iframe src={url} title={doc.type.name} className="h-[75vh] w-full border-0" />
              )}
            </div>

            {doc.can.history && (
              <section className="grid min-w-0 gap-2" aria-label="Version history">
                <h3 className="flex items-center gap-1.5 text-sm font-medium">
                  <History className="h-4 w-4" aria-hidden="true" />
                  Version history
                </h3>
                {history.isLoading && <Skeleton className="h-16 w-full" />}
                {history.isError && <p className="text-sm text-destructive">{documentErrorMessage(history.error, "Could not load the versions.")}</p>}
                {history.data && (
                  <ol className="grid min-w-0 gap-2">
                    {history.data.map((v) => (
                      <li key={v.id} className="grid min-w-0 gap-1 rounded-lg border border-border p-3 text-sm md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                        <div className="grid min-w-0 gap-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="font-medium">{`Version ${v.version}`}</span>
                            <Badge variant={TONE_VARIANT[documentStatusTone(v.status)]}>{HR_DOCUMENT_STATUS_TEXT[v.status]}</Badge>
                            {v.isCurrent && <Badge variant="success">Current</Badge>}
                            {v.deleted && !v.purged && <Badge variant="muted">Deleted</Badge>}
                            {v.purged && <Badge variant="muted">Deleted for good</Badge>}
                          </div>
                          <p className="min-w-0 break-words text-xs text-muted-foreground">
                            {[
                              `Uploaded ${when(v.uploadedAt)}${by(v.uploadedBy)}`,
                              decidedLine(v),
                              formatDocumentSize(v.sizeBytes),
                              compressionNote(v)
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          {v.rejectReason && <p className="min-w-0 break-words text-xs">{`Why: ${v.rejectReason}`}</p>}
                        </div>
                        {!v.isCurrent && !v.deleted && !v.purged && (
                          <div className="flex min-w-0 flex-wrap gap-2">
                            <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`View version ${v.version}`} onClick={() => setShown({ id: v.id, mime: v.mime, label: `Version ${v.version}` })}>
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
              </section>
            )}
          </>
        )}
      </SheetContent>
      <AlertDialog open={confirmRestore !== null} onOpenChange={(o) => !o && setConfirmRestore(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make version {confirmRestore?.version} current?</AlertDialogTitle>
            <AlertDialogDescription>It goes back to Waiting for HR.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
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
    </Sheet>
  );
}
