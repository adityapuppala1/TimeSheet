/**
 * The file itself, in the viewer. The bytes come from the same audited download route as Download, as a Blob turned
 * into an object URL for this panel only (never a query cache, never navigated to, revoked on close). PDFs render in
 * the browser's own PDF viewer (an iframe on the blob), images inline.
 */
import { useEffect, useState } from "react";
import { hrDocumentMimes } from "@timesheet/shared";
import { downloadErrorMessage } from "../../lib/hr-documents";
import { pdfFrameUrl } from "../../lib/pdf-frame";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { hrDocumentsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

export interface HrDocumentPreviewProps {
  id: string;
  mime: string;
  title: string;
  canOpen: boolean;
}

export function HrDocumentPreview({ id, mime, title, canOpen }: Readonly<HrDocumentPreviewProps>) {
  const [url, setUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!canOpen) return;
    let alive = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setLoadError(null);
    const load = async () => {
      try {
        const blob = await hrDocumentsApi.fetchBlob(id);
        if (!alive) return;
        // Always re-typed to one of the four stored types (the server's sniffed type, from the view): the same-origin iframe
        // then only ever renders a PDF or an image, never HTML, whatever a proxy said the response was.
        if (!(hrDocumentMimes as readonly string[]).includes(mime)) throw new Error("unsupported type");
        objectUrl = URL.createObjectURL(new Blob([blob], { type: mime }));
        setUrl(objectUrl);
      } catch (err) {
        if (alive) setLoadError(downloadErrorMessage(err));
      }
    };
    runInBackground(load());
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, mime, canOpen, attempt]);

  // A picture sets the box's height itself (capped on the image); everything else keeps room to load into.
  const fits = url !== null && mime.startsWith("image/");
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-lg border border-border bg-muted/30", !fits && "min-h-[320px]")}>
      <PreviewBody url={url} loadError={loadError} canOpen={canOpen} mime={mime} title={title} onAgain={() => setAttempt((n) => n + 1)} />
    </div>
  );
}

function PreviewBody({ url, loadError, canOpen, mime, title, onAgain }: Readonly<{ url: string | null; loadError: string | null; canOpen: boolean; mime: string; title: string; onAgain: () => void }>) {
  if (!canOpen) return <p className="p-4 text-sm text-muted-foreground">You can't open this document.</p>;
  if (loadError) {
    return (
      <div role="alert" className="grid justify-items-start gap-2 p-4">
        <p className="text-sm text-destructive">{loadError}</p>
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onAgain}>
          Try again
        </Button>
      </div>
    );
  }
  if (!url) return <Skeleton className="h-[60dvh] w-full" aria-label="Loading the document" />;
  if (mime.startsWith("image/")) return <img src={url} alt={title} className="mx-auto block max-h-[75dvh] w-auto max-w-full object-contain" />;
  // Deliberately NOT sandboxed: Chrome blocks PDFs inside sandboxed frames. Safe because the blob is re-typed to
  // application/pdf only (see hrDocumentMimes), so no HTML or SVG can render here.
  return <iframe src={pdfFrameUrl(url)} title={title} className="h-[60dvh] w-full border-0 lg:h-[78dvh]" />;
}
